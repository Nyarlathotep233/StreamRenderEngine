// Copyright Epic Games, Inc. All Rights Reserved.
import {contextBridge,ipcRenderer} from 'electron';
import type {DesktopApi,Result} from './shared';
async function invoke<T>(key:string,...args:unknown[]):Promise<T>{
 const result:Result<T>=await ipcRenderer.invoke(key,...args);
 if(!result.ok)throw new Error(result.error);
 return result.value;
}
const api:DesktopApi={
 getStatus:()=>invoke('backend:get-status'),
 startBackend:()=>invoke('backend:start'),
 stopBackend:(force=false)=>invoke('backend:stop',force),
 restartBackend:(force=false)=>invoke('backend:restart',force),
 endSession:id=>invoke('backend:end',id),
 shutdownPortable:()=>invoke('backend:shutdown'),
 getLogs:()=>invoke('backend:logs'),
 getSettings:()=>invoke('settings:read'),
 validate:data=>invoke('settings:validate',data),
 protect:op=>invoke('backend:protect',op),
 assess:render=>invoke('settings:assess',render),
 save:data=>invoke('settings:save',data),
 apply:data=>invoke('settings:apply',data),
 rollback:()=>invoke('settings:rollback'),
 collectDiagnostics:()=>invoke('backend:diagnostics'),
 choose:kind=>invoke('files:choose',kind),
 importConfig:()=>invoke('settings:import'),
 exportConfig:()=>invoke('settings:export'),
 pair:(invitation,ca)=>invoke('gateway:pair',invitation,ca),
 unpair:()=>invoke('gateway:unpair'),
 reconnect:()=>invoke('gateway:reconnect'),
 publicAccess:data=>invoke('gateway:access',data),
 runMaintenance:(op,source)=>invoke('service:maintenance',op,source),
 showRoute:route=>invoke('navigation:show-route',route),
 copy:text=>invoke('desktop:copy',text),
 folder:kind=>invoke('desktop:folder',kind),
 quit:(stop=false)=>invoke('desktop:quit',stop)
};
contextBridge.exposeInMainWorld('pixelStreamingDesktop',api);
