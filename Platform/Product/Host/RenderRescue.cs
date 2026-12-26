// Out-of-band, no display server or admin HTTP dependency. No PID or executable-name termination.
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Security.Principal;
using System.Web.Script.Serialization;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal static class RenderRescue {
    static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
    static readonly UTF8Encoding Utf=new UTF8Encoding(false);
    static string State,Config,Home;
    static void Local(string name){
        if((File.GetAttributes(name)&FileAttributes.ReparsePoint)!=0)
            throw new IOException("拒绝使用链接目录或文件。");
    }
    static Map Read(string name){
        Local(name);return Json.Deserialize<Map>(File.ReadAllText(name));
    }
    static void Put(string name,string content){
        string tmp=name+"."+Guid.NewGuid().ToString("N")+".tmp";
        using(var f=new FileStream(tmp,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
            byte[] data=Utf.GetBytes(content);f.Write(data,0,data.Length);f.Flush(true);
        }
        if(File.Exists(name)){Local(name);File.Replace(tmp,name,null);}else File.Move(tmp,name);
    }
    static FileStream Lock(string file){
        var name=Path.Combine(State,file);
        for(int i=0;i<80;i++){
            if(File.Exists(name))Local(name);
            try{return new FileStream(name,FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);}
            catch(IOException){Thread.Sleep(150);}
        }
        throw new IOException("未能确认宿主已释放进程组，请检查宿主版本及状态。");
    }
    static string Backup(){
        string dest=Path.Combine(Config,"rescue-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dest);
        foreach(string name in new[]{"deployment.json","last-good.json","candidate.json","deferred.json"}){
            string file=Path.Combine(Config,name);
            if(File.Exists(file)){Local(file);File.Copy(file,Path.Combine(dest,name));}
        }
        Console.WriteLine("配置备份："+dest);
        return dest;
    }
    static void Repair(string op,string flag){
        string backup=Backup();
        if(File.Exists(Path.Combine(Home,"secrets","apply-in-progress.json")))
            throw new IOException("凭据事务尚未完成。已保持暂停，请等待后台完成事务恢复。");
        string active=Path.Combine(Config,"deployment.json");
        string record=Path.Combine(State,"recovery.json");
        if(op=="resume"){
            if(File.Exists(record)){Local(record);File.Move(record,Path.Combine(backup,"recovery.json"));}
            if(File.Exists(flag))File.Move(flag,Path.Combine(backup,"pause.flag"));
            Console.WriteLine("已解除暂停。后台下次启动将按生效配置运行。");return;
        }
        var cfg=Read(op=="rollback"?Path.Combine(Config,"last-good.json"):active);
        if(Convert.ToInt32(cfg["schemaVersion"])!=2)throw new InvalidDataException("需要版本 2 配置。");
        var service=(Map)cfg["service"];
        service["autoStart"]=false;
        if(op=="safe"){
            var render=(Map)cfg["render"];
            render["instances"]=1;render["policy"]="shared";
        }
        string staged=Path.Combine(Config,"deferred.json");
        if(File.Exists(staged))File.Move(staged,Path.Combine(backup,"deferred.suspended.json"));
        Put(active,Json.Serialize(cfg));
        Console.WriteLine("配置已更新，自动渲染已关闭，仍保持暂停。");
    }
    static int Main(string[] args){
        Console.OutputEncoding=Utf;
        try{
            if(args.Length!=2||Array.IndexOf(new[]{"pause","disable","safe","rollback","backup","diagnose","resume"},args[0])<0){
                Console.WriteLine("RenderRescue pause|disable|safe|rollback|backup|diagnose|resume service|便携目录的16位编号");return 64;
            }
            string op=args[0],target=args[1];
            if(target=="service"){
                if(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator))
                    throw new UnauthorizedAccessException("请以管理员身份运行。");
                Home=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),"StreamRenderEngine");
            }else{
                if(!System.Text.RegularExpressions.Regex.IsMatch(target,@"\A[a-f0-9]{16}\z"))return 64;
                string area=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"StreamRenderEngine");
                Local(area);Local(Path.Combine(area,"Portable"));
                Home=Path.Combine(area,"Portable",target);
            }
            State=Path.Combine(Home,"state");Config=Path.Combine(Home,"config");
            Local(Home);Local(State);Local(Config);
            string flag=Path.Combine(State,"pause.flag");
            if(op=="backup"){Backup();return 0;}
            if(op=="diagnose"){
                string dest=Path.Combine(State,"diagnostics-"+Guid.NewGuid().ToString("N")+".json");
                var info=new Map{{"utc",DateTime.UtcNow.ToString("o")},{"paused",File.Exists(flag)}};
                foreach(string name in new[]{"recovery.json","resource-peak.json","health-summary.json"}){
                    string p=Path.Combine(State,name);
                    if(File.Exists(p))try{info[name]=Read(p);}catch{info[name]="unreadable";}
                }
                Put(dest,Json.Serialize(info));Console.WriteLine(dest);return 0;
            }
            if(!File.Exists(Path.Combine(State,"guard.version"))){
                using(Lock("owner.lock")){
                    if(op!="resume")Put(flag,"emergency");
                    if(op=="pause"||op=="resume")throw new IOException("旧版宿主不支持暂停标志，请离线使用 disable 或 safe。");
                    Repair(op,flag);
                }
                return 0;
            }
            using(Lock("rescue.lock")){
                if(op!="resume")Put(flag,"emergency");
                using(Lock("backend.lock")){
                    if(op=="pause")Console.WriteLine("已保持暂停。");
                    else Repair(op,flag);
                }
            }
            return 0;
        }catch(Exception e){Console.Error.WriteLine(e.Message);return 1;}
    }
}
