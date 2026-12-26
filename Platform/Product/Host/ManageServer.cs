// The interactive desktop never owns service children. Only maintenance verbs request UAC.
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Reflection;
using System.Net;
using System.Diagnostics;
using Microsoft.Win32;
using System.Security.Principal;
using System.Security.AccessControl;
using System.ServiceProcess;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.ComponentModel;

[assembly: AssemblyTitle("渲染服务安装与维护")]
[assembly: AssemblyProduct("渲染服务管理器")]
[assembly: AssemblyVersion("1.0.0.0")]
internal static class ManageServer
{
    const string Name="StreamRenderEngine",Label="渲染与交互服务";
    const string Branch=@"SOFTWARE\StreamRenderEngine";
    const string Account=@"NT SERVICE\StreamRenderEngine";
    static readonly string Media=Directory.GetParent(AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\')).FullName;
    static readonly string Program=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),Name);
    static readonly string Releases=Path.Combine(Program,"Releases");
    static readonly string Home=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),Name);
    static readonly string Access=Path.Combine(Home,"console");
    static readonly string Shortcut=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms),"渲染服务管理器.lnk");
    static readonly JavaScriptSerializer JSON=new JavaScriptSerializer();
    static readonly UTF8Encoding Utf8=new UTF8Encoding(false);
    static bool managed=false;
    static bool createdByThisProcess=false;
    static bool Admin(){return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);}
    static string Setting(string key){
        using(var reg=Registry.LocalMachine.OpenSubKey(Branch))return reg==null?"":Convert.ToString(reg.GetValue(key,""));
    }
    static void Save(string current,string previous){
        using(var reg=Registry.LocalMachine.CreateSubKey(Branch)){
            reg.SetValue("Current",current);reg.SetValue("Previous",previous??"");reg.SetValue("Home",Home);
            reg.SetValue("InstalledAt",DateTime.UtcNow.ToString("o"));
        }
    }
    static void Note(string message){
        string text=DateTime.UtcNow.ToString("o")+" "+message;
        if(managed){
            try{File.AppendAllText(Path.Combine(Home,"logs","maintenance.log"),text+Environment.NewLine,Utf8);}catch{}
            try{File.WriteAllText(Path.Combine(Access,"maintenance.json"),JSON.Serialize(new {message=message,at=DateTime.UtcNow.ToString("o")}),Utf8);}catch{}
        }
        try{Console.WriteLine(message);}catch{}
    }
    static bool Exists(){
        using(var key=Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\"+Name))return key!=null;
    }
    static bool Automatic(){
        using(var key=Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\"+Name))
            return key!=null&&Convert.ToInt32(key.GetValue("Start",0))==2;
    }
    static string Status(){
        if(!Exists())return "missing";
        try{using(var sc=new ServiceController(Name))return sc.Status.ToString();}
        catch{return "unknown";}
    }
    static void RequireKnown(){
        if(!Exists()||String.IsNullOrWhiteSpace(Setting("Current")))throw new InvalidOperationException("未发现本产品管理的后台服务。");
        Release(Setting("Current"));
        using(var key=Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\"+Name)){
            string boot=Convert.ToString(key.GetValue("ImagePath",""));
            if(!boot.Equals(Invocation(Setting("Current")),StringComparison.OrdinalIgnoreCase))
                throw new IOException("同名服务的启动路径与安装记录不符，已停止操作。");
        }
    }
    static string Release(string path){
        if(String.IsNullOrEmpty(path)||!String.Equals(Path.GetDirectoryName(Path.GetFullPath(path)),Releases,StringComparison.OrdinalIgnoreCase))
            throw new IOException("安装记录不是本产品的受管版本。");
        return Package.CheckRoot(path);
    }
    static void Grant(DirectorySecurity sec,IdentityReference id,FileSystemRights rights){
        sec.AddAccessRule(new FileSystemAccessRule(id,rights,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
    }
    static void SecureDir(string dir,SecurityIdentifier principal,SecurityIdentifier owner){
        var acl=new DirectorySecurity();acl.SetAccessRuleProtection(true,false);
        Grant(acl,new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid,null),FileSystemRights.FullControl);
        Grant(acl,new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null),FileSystemRights.FullControl);
        if(principal!=null)Grant(acl,principal,FileSystemRights.Modify);
        if(owner!=null)Grant(acl,owner,FileSystemRights.ReadAndExecute);
        if(Directory.Exists(dir)){
            Package.CheckRoot(dir);
            var current=(SecurityIdentifier)Directory.GetAccessControl(dir).GetOwner(typeof(SecurityIdentifier));
            if(!current.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid)&&!current.IsWellKnown(WellKnownSidType.LocalSystemSid)&&
               !current.Equals(WindowsIdentity.GetCurrent().User)&&!current.Equals(principal))
                throw new UnauthorizedAccessException("发现非受信任用户创建的数据目录，请由管理员核实后重试。");
            Directory.SetAccessControl(dir,acl);
        }else Directory.CreateDirectory(dir,acl);
    }
    static void Prepare(string target){
        var sid=(SecurityIdentifier)new NTAccount(Account).Translate(typeof(SecurityIdentifier));
        SecureDir(Home,sid,null);
        string stored=Setting("Operator");
        var op=String.IsNullOrEmpty(stored)?WindowsIdentity.GetCurrent().User:new SecurityIdentifier(stored);
        SecureDir(Access,sid,op);
        using(var key=Registry.LocalMachine.CreateSubKey(Branch))key.SetValue("Operator",op.Value);
        foreach(string area in new[]{"logs","data","state","config","secrets"})
            SecureDir(Path.Combine(Home,area),sid,null);
        var sec=Directory.GetAccessControl(target);Grant(sec,sid,FileSystemRights.ReadAndExecute);Directory.SetAccessControl(target,sec);
        managed=true;
        string config=Path.Combine(Home,"config","deployment.json");
        if(File.Exists(config)){
            if((File.GetAttributes(config)&FileAttributes.ReparsePoint)!=0)throw new IOException("拒绝外部链接配置。");
            File.Copy(config,Path.Combine(Home,"config","before-"+DateTime.UtcNow.ToString("yyyyMMddTHHmmssfff")+".json"));
        }
    }
    static string Escape(string value){return "\""+value.Replace("\"","\\\"")+"\"";}
    static string Invocation(string root){return "\""+Path.Combine(root,"Services","RenderHost.exe")+"\" --service \""+Home+"\"";}
    static void Sc(string action,string options){
        var start=new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"sc.exe"),action+" "+Name+" "+options){
            UseShellExecute=false,CreateNoWindow=true,RedirectStandardError=true,RedirectStandardOutput=true
        };
        using(var process=Process.Start(start)){
            process.StandardOutput.ReadToEnd();process.StandardError.ReadToEnd();
            process.WaitForExit();
            if(process.ExitCode!=0)throw new Win32Exception(process.ExitCode,"Windows 服务操作失败 "+action+" ("+process.ExitCode+")");
        }
    }
    static void Configure(string root,bool create){
        Sc(create?"create":"config","binPath= "+Escape(Invocation(root))+" start= "+(create||Automatic()?"auto":"demand")+" type= own error= normal obj= "+Escape(Account)+" DisplayName= "+Escape(Label));
        if(create)createdByThisProcess=true;
        Sc("sidtype","unrestricted");
        Sc("description",Escape("独立于交互式会话托管离屏渲染、实时信令、网页和可选反向隧道。"));
        Sc("failure","reset= 86400 actions= restart/5000/restart/12000/restart/60000");
        Sc("failureflag","1");
    }
    static void Stop(){
        using(var sc=new ServiceController(Name)){
            sc.Refresh();
            if(sc.Status==ServiceControllerStatus.StartPending)sc.WaitForStatus(ServiceControllerStatus.Running,TimeSpan.FromSeconds(35));
            if(sc.Status==ServiceControllerStatus.Stopped)return;
            Note("正在停止旧版本并回收所属进程。");
            if(sc.Status!=ServiceControllerStatus.StopPending)sc.Stop();
            sc.WaitForStatus(ServiceControllerStatus.Stopped,TimeSpan.FromSeconds(45));
        }
    }
    static Dictionary<string,object> Document(string file){
        return JSON.Deserialize<Dictionary<string,object>>(File.ReadAllText(file,Utf8));
    }
    static bool Online(string root){
        try{
            var reg=Document(Path.Combine(Access,"controller.json"));
            if(!Convert.ToString(reg["root"]).Equals(root,StringComparison.OrdinalIgnoreCase)||Convert.ToString(reg["scope"])!="service")return false;
            int port=Convert.ToInt32(reg["port"]);
            if(port<1||port>65535||Process.GetProcessById(Convert.ToInt32(reg["pid"])).SessionId!=0)return false;
            var req=(HttpWebRequest)WebRequest.Create("http://127.0.0.1:"+port+"/status");
            req.Proxy=null;req.AllowAutoRedirect=false;req.Method="POST";req.Timeout=3200;req.ReadWriteTimeout=3200;
            req.Headers["Authorization"]="Bearer "+File.ReadAllText(Path.Combine(Access,"control.key")).Trim();
            req.ContentType="application/json";req.ContentLength=2;
            using(var stream=req.GetRequestStream())stream.Write(new byte[]{123,125},0,2);
            using(var resp=req.GetResponse())
            using(var reader=new StreamReader(resp.GetResponseStream(),Utf8)){
                var status=JSON.Deserialize<Dictionary<string,object>>(reader.ReadToEnd());
                string phase=Convert.ToString(status["phase"]);
                return phase=="ready"||phase=="streaming"||phase=="stopped"&&!Convert.ToBoolean(status["expected"]);
            }
        }catch{return false;}
    }
    static void Start(string root,bool confirm){
        using(var sc=new ServiceController(Name)){
            if(sc.Status==ServiceControllerStatus.Stopped)sc.Start();
            sc.WaitForStatus(ServiceControllerStatus.Running,TimeSpan.FromSeconds(45));
        }
        Note("Windows 服务已运行，正在核对后台注册与渲染心跳。");
        if(!confirm)return;
        int seconds=220;
        try{
            var cfg=Document(Path.Combine(Home,"config","deployment.json"));
            var session=cfg["session"] as Dictionary<string,object>;
            seconds=Math.Max(60,Math.Min(1845,Convert.ToInt32(session["readySeconds"])+40));
        }catch{}
        DateTime end=DateTime.UtcNow.AddSeconds(seconds);
        while(DateTime.UtcNow<end){
            if(Online(root)){Note("后台已按生效配置就绪。首帧和交互仍需由浏览器确认。");return;}
            Thread.Sleep(1350);
        }
        throw new System.TimeoutException("后台未能按时就绪，请核查 GPU 驱动、服务账户权限和端口。");
    }
    static void ShortcutFor(string root){
        try{
            Type shellType=Type.GetTypeFromProgID("WScript.Shell");
            object shell=Activator.CreateInstance(shellType);
            object link=shellType.InvokeMember("CreateShortcut",BindingFlags.InvokeMethod,null,shell,new object[]{Shortcut});
            Type t=link.GetType();
            string exe=Path.Combine(root,"渲染服务管理器.exe");
            t.InvokeMember("TargetPath",BindingFlags.SetProperty,null,link,new object[]{exe});
            t.InvokeMember("WorkingDirectory",BindingFlags.SetProperty,null,link,new object[]{root});
            t.InvokeMember("Save",BindingFlags.InvokeMethod,null,link,null);
        }catch{Note("无法创建开始菜单项，可从当前运行目录打开管理器。");}
    }
    static void Install(string operation,string source){
        bool create=operation=="install";
        if(create&&Exists())throw new InvalidOperationException("服务已存在，请使用升级。");
        if(!create)RequireKnown();
        string old=create?"":Release(Setting("Current"));
        string target;
        if(operation=="rollback"){
            target=Release(Setting("Previous"));
            Package.Verify(target);
        }else{
            string tag=DateTime.UtcNow.ToString("yyyyMMdd-HHmmss-fff")+"-"+Guid.NewGuid().ToString("N").Substring(0,6);
            Directory.CreateDirectory(Releases);Package.CheckRoot(Releases);
            target=Package.Join(Releases,tag);
            Note("正在校验并暂存离线版本。");
            Package.Verify(source,target);
            Package.Verify(target);
        }
        if(!create){managed=true;Stop();}
        bool registered=false;
        try{
            Configure(target,create);registered=true;
            Prepare(target);
            Save(target,old);
            ShortcutFor(target);
            Note("已登记自动启动和故障恢复策略。");
            Start(target,true);
        }catch(Exception ex){
            if(create){
                // Keep a known installation accessible for driver or project repairs.
                if(registered&&String.Equals(Setting("Current"),target,StringComparison.OrdinalIgnoreCase)){
                    Note("已安装但尚未就绪。"+ex.Message);throw new InstalledException();
                }
                if(createdByThisProcess&&Exists())try{Stop();Sc("delete","");}catch{}
                throw;
            }
            Note("版本切换失败，正在恢复原程序。"+ex.Message);
            Stop();Configure(old,false);Save(old,target);ShortcutFor(old);Start(old,true);
            throw new RevertedException();
        }
    }
    class RevertedException:Exception{}
    class InstalledException:Exception{}
    static void Remove(){
        RequireKnown();managed=true;
        Stop();Sc("delete","");
        try{if(File.Exists(Shortcut))File.Delete(Shortcut);}catch{Note("请手动移除旧的开始菜单入口。");}
        using(var reg=Registry.LocalMachine.OpenSubKey(Branch,true)){
            if(reg!=null){reg.DeleteValue("Current",false);reg.DeleteValue("Previous",false);}
        }
        try{string token=Path.Combine(Access,"control.key");if(File.Exists(token))File.Delete(token);}catch{}
        Note("服务已移除。为保护自定义内容，已保留本地程序版本、项目和配置。");
    }
    static int Elevate(string op,string source){
        string file=Assembly.GetExecutingAssembly().Location;
        string args=op+(op=="upgrade"||op=="install"?" "+Escape(source):"");
        try{
            var psi=new ProcessStartInfo(file,args){UseShellExecute=true,Verb="runas",WindowStyle=ProcessWindowStyle.Hidden,WorkingDirectory=Media};
            using(var p=Process.Start(psi)){p.WaitForExit();return p.ExitCode;}
        }catch(Win32Exception e){return e.NativeErrorCode==1223?20:21;}
    }
    [STAThread]
    static int Main(string[] args){
        Console.OutputEncoding=Utf8;
        try{
            string op=args.Length>0?args[0].ToLowerInvariant():"status";
            string source=args.Length>1?Path.GetFullPath(args[1].TrimEnd('\\')):Media;
            if(op=="status"){
                Console.WriteLine(JSON.Serialize(new{installed=Exists(),automatic=Automatic(),current=Setting("Current"),hasPrevious=Setting("Previous")!="",home=Home,status=Status(),elevated=Admin()}));return 0;
            }
            if(op=="check"){Note("校验通过，共 "+Package.Verify(source)+" 个文件。");return 0;}
            if(op=="copy-only"&&args.Length==3&&!Admin()){
                // No service changes. This only creates a new destination under the caller's own write permissions.
                string dest=Path.GetFullPath(args[2]);
                if(Directory.Exists(dest)||dest.StartsWith(@"\\")||dest.StartsWith(Program,StringComparison.OrdinalIgnoreCase))return 16;
                int n=Package.Verify(source,dest);
                if(Package.Verify(dest)!=n)return 15;
                Note("已验证独立副本。");return 0;
            }
            if(Array.IndexOf(new[]{"install","upgrade","rollback","uninstall","start","stop","restart","repair","automatic","manual"},op)<0)return 64;
            if(!Admin())return Elevate(op,source);
            bool unique;
            using(var mutex=new Mutex(true,@"Global\StreamRenderEngine_Maintenance",out unique)){
                if(!unique)return 18;
                try{
                    if(op=="install"||op=="upgrade"||op=="rollback")Install(op,source);
                    else if(op=="uninstall")Remove();
                    else{
                        RequireKnown();managed=true;
                        if(op=="automatic"||op=="manual"){Sc("config","start= "+(op=="automatic"?"auto":"demand"));return 0;}
                        string root=Release(Setting("Current"));
                        if(op=="repair"){Package.Verify(root);Stop();Configure(root,false);Prepare(root);ShortcutFor(root);}
                        if(op=="restart"||op=="stop")Stop();
                        if(op!="stop")Start(root,op=="repair");
                    }
                    Note("维护操作已完成。");return 0;
                }finally{mutex.ReleaseMutex();}
            }
        }catch(InstalledException){return 23;}
        catch(RevertedException){Note("已恢复原版本。");return 24;}
        catch(UnauthorizedAccessException e){Note("请检查管理员授权与文件权限。"+e.Message);return 22;}
        catch(InvalidDataException e){Note(e.Message);return 15;}
        catch(Exception ex){Note(ex.Message);return 25;}
    }
}
