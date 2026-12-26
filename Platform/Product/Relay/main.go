// Relay belongs to a single, authenticated viewer. TURN credentials and peer
// nominations arrive on the supervisor pipe, never on the process command line.
// ICE checks, DTLS, SRTP and the data channel still terminate at the browser and UE.
package main

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/turn/v5"
)

type server struct {
	Host      string
	Port      int
	Transport string
}
type config struct {
	Servers    []server
	Username   string
	Credential string
	Trust      string
	Engine     string
	Port       int
	Low        int
	High       int
}
type peer struct {
	Address string
	Port    int
	ID      int
}
type allocation struct {
	relay   net.PacketConn
	conn    net.PacketConn
	client  *turn.Client
	address *net.UDPAddr
	via     string
}

func (a *allocation) close() {
	if a.relay != nil {
		_ = a.relay.Close()
	}
	if a.client != nil {
		a.client.Close()
	}
	if a.conn != nil {
		_ = a.conn.Close()
	}
}

var errInvalid = errors.New("invalid media settings")

func establish(parent context.Context, c config, s server) (*allocation, error) {
	if len(s.Host) == 0 || len(s.Host) > 254 || s.Port < 1 || s.Port > 65535 {
		return nil, errInvalid
	}
	ctx, cancel := context.WithTimeout(parent, 5200*time.Millisecond)
	defer cancel()
	candidates, err := net.DefaultResolver.LookupIP(ctx, "ip4", s.Host)
	if err != nil || len(candidates) == 0 {
		return nil, errInvalid
	}
	target := net.JoinHostPort(candidates[0].String(), strconv.Itoa(s.Port))
	a := &allocation{via: s.Transport}
	completed := false
	defer func() {
		if !completed {
			a.close()
		}
	}()
	switch s.Transport {
	case "udp":
		conn, e := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero})
		if e != nil {
			return nil, e
		}
		_ = conn.SetReadBuffer(2 << 20)
		_ = conn.SetWriteBuffer(2 << 20)
		a.conn = conn
	case "tcp", "tls":
		d := net.Dialer{KeepAlive: 15 * time.Second}
		sock, e := d.DialContext(ctx, "tcp4", target)
		if e != nil {
			return nil, e
		}
		if s.Transport == "tls" {
			opt := &tls.Config{ServerName: s.Host, MinVersion: tls.VersionTLS12}
			if c.Trust != "" {
				pool := x509.NewCertPool()
				if !pool.AppendCertsFromPEM([]byte(c.Trust)) {
					sock.Close()
					return nil, errInvalid
				}
				opt.RootCAs = pool
			}
			tx := tls.Client(sock, opt)
			if e = tx.HandshakeContext(ctx); e != nil {
				sock.Close()
				return nil, e
			}
			sock = tx
		}
		a.conn = turn.NewSTUNConn(sock)
	default:
		return nil, errInvalid
	}
	a.client, err = turn.NewClient(&turn.ClientConfig{Conn: a.conn, TURNServerAddr: target, Username: c.Username, Password: c.Credential, RequestedAddressFamily: turn.RequestedAddressFamilyIPv4})
	if err != nil {
		return nil, err
	}
	if err = a.client.Listen(); err != nil {
		return nil, err
	}
	if a.relay, err = a.client.AllocateWithContext(ctx); err != nil {
		return nil, err
	}
	var ok bool
	a.address, ok = a.relay.LocalAddr().(*net.UDPAddr)
	if !ok || a.address.IP.To4() == nil || a.address.Port < c.Low || a.address.Port > c.High {
		return nil, errInvalid
	}
	completed = true
	return a, nil
}

// Race IPv4 UDP with the configured TCP and TLS fallbacks. Release losing allocations.
func allocate(c config) *allocation {
	ctx, cancel := context.WithTimeout(context.Background(), 9500*time.Millisecond)
	defer cancel()
	results := make(chan *allocation)
	for i, item := range c.Servers {
		go func(n int, s server) {
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Duration(n) * 520 * time.Millisecond):
			}
			a, _ := establish(ctx, c, s)
			select {
			case results <- a:
			case <-ctx.Done():
				if a != nil {
					a.close()
				}
			}
		}(i, item)
	}
	for range c.Servers {
		select {
		case <-ctx.Done():
			return nil
		case a := <-results:
			if a != nil {
				return a
			}
		}
	}
	return nil
}
func validTarget(c config) bool {
	ip := net.ParseIP(c.Engine)
	if ip == nil || ip.To4() == nil || ip.IsUnspecified() || ip.IsMulticast() || ip.IsLoopback() {
		return false
	}
	if c.Port < 1024 || c.Port > 65535 || len(c.Servers) == 0 || len(c.Servers) > 8 || c.Low < 1024 || c.High > 65535 || c.High < c.Low {
		return false
	}
	if c.Username == "" || len(c.Username) > 160 || c.Credential == "" || len(c.Credential) > 200 || len(c.Trust) > 24000 {
		return false
	}
	list, e := net.InterfaceAddrs()
	if e != nil {
		return false
	}
	for _, addr := range list {
		v, ok := addr.(*net.IPNet)
		if ok && v.IP.Equal(ip) {
			return true
		}
	}
	return false
}

// Only a nominated port of this same TURN service can be a peer.
// Each nominated relay candidate has its own connected socket to a single local UE socket.
func validPeer(p peer, c config, ip *net.UDPAddr) bool {
	return p.ID >= 0 && p.ID < 12 && p.Port >= c.Low && p.Port <= c.High && p.Port != ip.Port && ip.IP.Equal(net.ParseIP(p.Address))
}

type status struct {
	Kind    string `json:"kind"`
	Address string `json:"address,omitempty"`
	Port    int    `json:"port,omitempty"`
	Via     string `json:"via,omitempty"`
	ID      int    `json:"id"`
	Up      uint64 `json:"up,omitempty"`
	Down    uint64 `json:"down,omitempty"`
}

func run(input io.Reader, output io.Writer) int {
	scan := bufio.NewScanner(input)
	var c config
	if !scan.Scan() || json.Unmarshal(scan.Bytes(), &c) != nil || !validTarget(c) {
		return 11
	}
	a := allocate(c)
	if a == nil {
		return 20
	}
	defer a.close()
	enc := json.NewEncoder(output)
	var writer sync.Mutex
	send := func(s status) { writer.Lock(); defer writer.Unlock(); _ = enc.Encode(s) }
	send(status{Kind: "allocation", Address: a.address.IP.String(), Port: a.address.Port, Via: a.via})
	var routes sync.Map
	var up, down atomic.Uint64
	var active atomic.Int64
	active.Store(time.Now().Unix())
	done := make(chan struct{})
	defer close(done)
	defer routes.Range(func(_, v any) bool { _ = v.(*net.UDPConn).Close(); return true })
	failed := make(chan struct{})
	go func() {
		defer close(failed)
		b := make([]byte, 8193)
		for {
			n, address, e := a.relay.ReadFrom(b)
			if e != nil {
				return
			}
			if n < 2 || n >= len(b) {
				continue
			}
			if ch, ok := routes.Load(address.String()); ok {
				if _, e := ch.(*net.UDPConn).Write(b[:n]); e == nil {
					down.Add(uint64(n))
					active.Store(time.Now().Unix())
				}
			}
		}
	}()
	requests := make(chan peer, 12)
	go func() {
		defer close(requests)
		for scan.Scan() {
			var p peer
			if len(scan.Bytes()) > 512 || json.Unmarshal(scan.Bytes(), &p) != nil {
				return
			}
			select {
			case requests <- p:
			case <-done:
				return
			}
		}
	}()
	check := time.NewTicker(5 * time.Second)
	defer check.Stop()
	local := net.ParseIP(c.Engine)
	engine := &net.UDPAddr{IP: local, Port: c.Port}
	count := 0
	for {
		select {
		case <-failed:
			return 24
		case t := <-check.C:
			if t.Unix()-active.Load() > 64 {
				return 0
			}
			send(status{Kind: "traffic", Up: up.Load(), Down: down.Load()})
		case p, ok := <-requests:
			if !ok {
				return 0
			}
			if count >= 12 || !validPeer(p, c, a.address) {
				continue
			}
			peerAddr := &net.UDPAddr{IP: a.address.IP, Port: p.Port}
			if _, dup := routes.Load(peerAddr.String()); dup {
				continue
			}
			conn, e := net.DialUDP("udp4", &net.UDPAddr{IP: local}, engine)
			if e != nil {
				continue
			}
			if count == 0 {
				// A TURN permission applies to one IP. The port filter below is narrower.
				if e = a.client.CreatePermission(peerAddr); e != nil {
					conn.Close()
					return 22
				}
			}
			count++
			_ = conn.SetReadBuffer(2 << 20)
			_ = conn.SetWriteBuffer(2 << 20)
			routes.Store(peerAddr.String(), conn)
			go func(local *net.UDPConn, dst *net.UDPAddr) {
				b := make([]byte, 8193)
				for {
					n, err := local.Read(b)
					if err != nil {
						return
					}
					if n < 2 || n >= len(b) {
						continue
					}
					if _, err := a.relay.WriteTo(b[:n], dst); err == nil {
						up.Add(uint64(n))
						active.Store(time.Now().Unix())
					}
				}
			}(conn, peerAddr)
			send(status{Kind: "peer", ID: p.ID, Address: c.Engine, Port: conn.LocalAddr().(*net.UDPAddr).Port})
		}
	}
}

func main() { os.Exit(run(os.Stdin, os.Stdout)) }
