// Copyright Epic Games, Inc. All Rights Reserved.
// The isolated renderer only sees this small structured interface, never a service credential.
export type DesktopRoute='overview'|'sessions'|'project'|'network'|'render'|'logs'|'system';
export type BackendLifecycle='sleeping'|'stopped'|'initializing'|'ready'|'waiting'|'applying'|'streaming'|'fault'|'offline';
export interface Project {
 name:string;version:string;protocol:string;icon:string;executable:string;workDir:string;
 dashboard:string;entry:string;args:string[];map:string;health:boolean;api:string;
}
export const capacityModes={conservative:'保守',balanced:'均衡',performance:'高性能'};
export const streamPriorities={smooth:'帧率优先',balanced:'均衡',detail:'画质优先'};
export interface Deployment {
 schemaVersion:number; project:Project;
 network:{host:string;listen:string;scheme:'http'|'https';port:number;prefix:string;access:'lan'|'code';certificate:string;keyFile:string;publicUrl:string;trustedProxy:string;stun:string[];turn:string[];ttl:number;relayOnly:boolean};
 ports:{admin:number;player:number;streamer:number;mediaMin:number;mediaMax:number};
  render:{width:number;height:number;fps:number;bitrate:number;autoResolution:boolean;autoBitrate:boolean;streamPriority:keyof typeof streamPriorities;lanKbps:number;gatewayKbps:number;lanUtilization:75|85|95;gatewayUtilization:75|85|95;capacity:number;codec:string;instances:number;policy:string;capacityMode:keyof typeof capacityModes;minFree:number};
 service:{autoStart:boolean;autoRecover:boolean;sleepMinutes:number;failureLimit:number;stableSeconds:number;healthySeconds:number;overloadSeconds:number;hangSeconds:number;retrySeconds:number;maxBackoff:number;backups:number;logDir:string;dataDir:string;retentionDays:number};
 session:{minutes:number;idleSeconds:number;readySeconds:number;graceSeconds:number;heartbeatSeconds:number};
 gateway:{publicUrl:string;endpoint:string;caFile:string;relayOnly:boolean};
}
export interface DesktopSettings {pending?:{config:Deployment;onBoot:boolean};cfg:Deployment;defaults:Deployment;hasRelay:boolean;hasLocalCode:boolean;paths:Record<string,string>}
export type Change={config:Deployment;lanCode?:string;turnKey?:string;confirm?:boolean;stopFirst?:boolean;onBoot?:boolean};
export type Port=[string,string,string|number,string,string];
export type Preflight={addresses?:{local:string;share:string};issues:string[];ports:{name:string;number:number;address:string}[];diff:string[];impact:'live'|'restart'};
export type Viewer={id:string;slot:number;remote:boolean;started:number;expires:number;attached:boolean;decoding:boolean;fps:number|null;bitrate:number|null;width:number|null;height:number|null;frames:number;path:string;media?:{port:number;active:boolean;sent:number;drop:number}[]};
type Adaptive={enabled:boolean;mode:number;tier:number;floor:number;ceiling:number;scale:number;budgetMs:number;gpuMs:number;gameMs:number;renderMs:number;aa:number};
export type Slot={index:number;phase:string;pid:number|null;started:number;ready:number|null;retry:number;detail:string;registered:boolean;metrics?:{fps:number;target:number;frame:number;rtcFps:number;kbps:number;adapter?:string;rhi?:string;encoderCodec?:string;windowsSession?:number;outputWidth?:number;outputHeight?:number;minKbps?:number;maxKbps?:number;cameraMoving?:boolean;motionProtocol?:number;adaptive?:Adaptive}};
export type Gpu={name:string;driver:string;matched?:boolean;count?:number;total:number|null;used:number|null;load:number|null;encoder:number|null};
export type NetworkCard={name:string;address:string;private:boolean;virtual:boolean;linkLocal:boolean};
export type Entry={time:string;component:string;level:string;detail:string};
export type Installation={installed:boolean;automatic:boolean;current:string;home:string;hasPrevious:boolean;elevated:boolean;status:string;portableHome:string;localRoot:string;phase?:string;message?:string;version:string;adminError?:string};
export type Protection={
 level:string;reason:string;first:string;free:number|null;safe:number;additional:number;waiting:number;sleepAt?:number|null;
 autoStart:boolean;autoRecover:boolean;paused:boolean;owner:boolean;trip:string;count:number;last:string;time:number;
 lastExit?:{pid:number;at:number;elapsedMs:number};
 memory?:{total:number;free:number;commit:number;limit:number;processes?:Record<number,{commit?:number;local?:{usage:number;budget:number}|null}>};
 feedback?:Record<number,{frame?:number;slowFrames?:number;windowMaxMs?:number;issue?:string}>
};
export interface BackendState {
 protection?:Protection;
 commits?:{at:number;system:number|null;ue:Record<number,number|null>}[];
 scope:'portable'|'service';phase:BackendLifecycle;version:string;root:string;home:string;
 started:number;expected:boolean;adminPort:number;pid:number;op:string;
 slots:Slot[];sessions:Viewer[];gpu?:Gpu;component:{page:boolean;signal:boolean;renderer:boolean;decoding:number;protocol:string};
 project:Project;render:Deployment['render'];capacity:number;online:number;connections:number;faults:string[];
 links:{local:string;share:string;external:string;cautions:string[];interfaces:NetworkCard[]};
 edge:{phase:string;hint:string;turn:string[];clients:number;retryAt:number;since?:number};
 ports:Port[];retryAt:number;availableBackups:boolean;watching?:Viewer;icon?:string;
}
export type Snapshot={server?:BackendState;install:Installation};
export type FileKind='dir'|'exe'|'html'|'image'|'cert'|'key'|'json'|'upgrade';
export type Action='automatic'|'manual'|'install'|'upgrade'|'start'|'stop'|'restart'|'repair'|'rollback'|'uninstall'|'check';
export type LinkName='local'|'share'|'external';
export type Result<T>={ok:true;value:T}|{ok:false;error:string};
export interface DesktopApi {
 getStatus():Promise<Snapshot>;
 startBackend():Promise<void>;
 stopBackend(force?:boolean):Promise<void>;
 restartBackend(force?:boolean):Promise<void>;
 shutdownPortable():Promise<void>;
 endSession(id:string):Promise<void>;
 getSettings():Promise<DesktopSettings>;
 validate(data:Change):Promise<Preflight>;
 protect(op:'emergency'|'safe'|'management'|'resume'):Promise<void>;
 assess(render:Deployment['render']):Promise<Protection>;
 save(data:Change):Promise<void>;
 apply(data:Change):Promise<void>;
 rollback():Promise<void>;
 getLogs():Promise<Entry[]>;
 collectDiagnostics():Promise<string>;
 choose(kind:FileKind):Promise<string>;
 importConfig():Promise<Deployment|null>;
 exportConfig():Promise<string>;
 pair(invitation:string,ca:string):Promise<void>;
 unpair():Promise<void>;
 publicAccess(data:PublicChange&{origin:string}):Promise<PublicAccess>;
 reconnect():Promise<void>;
 runMaintenance(action:Action,source?:string):Promise<string>;
 showRoute(route:LinkName):Promise<void>;
 copy(text:string):Promise<void>;
 folder(kind:'root'|'home'|'logs'|'manual'):Promise<void>;
 quit(stopBackend?:boolean):Promise<void>;
}
declare global {interface Window {pixelStreamingDesktop:DesktopApi}}
export type PublicAccess={code:string;links:{id:string;code:string;expiresAt:number}[]};
export type PublicChange={op:'list'|'rotate'|'create'|'bind'|'bindShare'|'revoke';id?:string;code?:string;random?:boolean;minutes?:number};
