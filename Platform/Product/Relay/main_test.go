package main

import (
	"bytes"
	"net"
	"testing"
)

func TestLocalAndRelayBounds(t *testing.T) {
	c := config{Low: 53000, High: 53500, Engine: "192.0.2.23", Port: 49152}
	if validTarget(c) {
		t.Fatal("nonlocal target")
	}
	allocation := &net.UDPAddr{IP: net.ParseIP("203.0.113.4"), Port: 53001}
	for _, p := range []peer{{"203.0.113.5", 53002, 0}, {"203.0.113.4", 53001, 0}, {"203.0.113.4", 53501, 0}, {"203.0.113.4", 53002, 12}, {"127.0.0.1", 53002, 0}} {
		if validPeer(p, c, allocation) {
			t.Fatal("unexpected permission")
		}
	}
	if !validPeer(peer{"203.0.113.4", 53002, 3}, c, allocation) {
		t.Fatal("expected valid peer")
	}
	if run(bytes.NewBufferString("{}\n"), new(bytes.Buffer)) != 11 {
		t.Fatal("missing settings")
	}
}
