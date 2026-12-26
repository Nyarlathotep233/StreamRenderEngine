// .NET Framework 4.8 host. The SCM path never attaches to a logged-in desktop.
using System;
using System.Text;
using System.IO;
using System.ServiceProcess;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.ComponentModel;
using System.Globalization;
using System.Reflection;

[assembly: AssemblyTitle("渲染与交互服务")]
[assembly: AssemblyDescription("离屏渲染与串流服务宿主")]
[assembly: AssemblyProduct("渲染服务管理器")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

internal sealed class RenderHost : ServiceBase
{
    private const string InternalName = "StreamRenderEngine";
    private readonly string bin = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    private readonly string home;
    private readonly bool service;
    private readonly ManualResetEvent stop = new ManualResetEvent(false);
    private readonly ManualResetEvent finished = new ManualResetEvent(false);
    private Thread monitor;
    private readonly object noteLock = new object();
    private FileStream owner;
    private string stopPath;
    private string logFile;
    private readonly int pid = Process.GetCurrentProcess().Id;
    private RenderHost(bool scm, string data)
    {
        ServiceName=InternalName;
        CanStop=true;
        CanShutdown=true;
        CanHandleSessionChangeEvent=scm;
        AutoLog=false;
        service=scm;
        home=Path.GetFullPath(data);
        stopPath=Path.Combine(home,"state","host.stop");
        logFile=Path.Combine(home,"logs","host.log");
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Perf {
        public uint Size;
        public UIntPtr Commit, Limit, Peak, Physical, Available, Cache, Kernel, Paged, Nonpaged, Page;
        public uint Handles, Processes, Threads;
    }
    [DllImport("psapi.dll")] static extern bool GetPerformanceInfo(out Perf info,int size);
    // PERF_COUNTER_LARGE_RAWCOUNT, single snapshot. Do not enumerate every Windows counter category.
    [StructLayout(LayoutKind.Sequential)]struct Item{public IntPtr Name;public uint Status;public long Value;}
    [DllImport("pdh.dll")]static extern uint PdhOpenQueryW(IntPtr source,UIntPtr user,out IntPtr query);
    [DllImport("pdh.dll",CharSet=CharSet.Unicode)]static extern uint PdhAddEnglishCounterW(IntPtr query,string path,UIntPtr user,out IntPtr counter);
    [DllImport("pdh.dll")]static extern uint PdhCollectQueryData(IntPtr query);
    [DllImport("pdh.dll")]static extern uint PdhGetFormattedCounterArrayW(IntPtr counter,uint format,ref uint bytes,out uint count,IntPtr buffer);
    [DllImport("pdh.dll")]static extern uint PdhCloseQuery(IntPtr query);
    // Windows SDK d3dkmthk.h, x64. DXGI on the sampler itself would return the
    // sampler's budget. Ask WDDM for this process and its actual LOCAL segment.
    [StructLayout(LayoutKind.Sequential)]struct Adapter{public uint Low,High,Handle;}
    [StructLayout(LayoutKind.Sequential)]struct VideoMemoryInfo{
        public IntPtr ProcessHandle;
        public uint AdapterHandle,Group;
        public ulong Budget,Usage,Reservation,Available;
        public uint PhysicalIndex;
    }
    [DllImport("kernel32.dll")]static extern IntPtr OpenProcess(uint access,bool inherit,int pid);
    [DllImport("gdi32.dll")]static extern int D3DKMTOpenAdapterFromLuid(ref Adapter a);
    [DllImport("gdi32.dll")]static extern int D3DKMTQueryVideoMemoryInfo(ref VideoMemoryInfo info);
    [DllImport("gdi32.dll")]static extern int D3DKMTCloseAdapter(ref uint handle);
    sealed class LocalMemory {
        public string adapter;
        public double budget,usage;
    }
    static LocalMemory LocalBudget(int id,string counter){
        if(counter==null)return null;
        // pid_N_luid_0xHHHHHHHH_0xLLLLLLLL_phys_N
        string[] parts=counter.Split('_');
        var a=new Adapter();
        uint index;
        if(parts.Length!=7||parts[2]!="luid"||parts[5]!="phys"||!parts[3].StartsWith("0x")||!parts[4].StartsWith("0x")||
            !uint.TryParse(parts[3].Substring(2),NumberStyles.HexNumber,CultureInfo.InvariantCulture,out a.High)||
            !uint.TryParse(parts[4].Substring(2),NumberStyles.HexNumber,CultureInfo.InvariantCulture,out a.Low)||
            !uint.TryParse(parts[6],out index))return null;
        IntPtr handle=OpenProcess(0x0400,false,id); // PROCESS_QUERY_INFORMATION; never pass NULL (self).
        if(handle==IntPtr.Zero)return null;
        try{
            if(D3DKMTOpenAdapterFromLuid(ref a)!=0)return null;
            try{
                var q=new VideoMemoryInfo{ProcessHandle=handle,AdapterHandle=a.Handle,Group=0,PhysicalIndex=index};
                if(D3DKMTQueryVideoMemoryInfo(ref q)!=0||q.Budget==0)return null;
                return new LocalMemory {adapter=parts[3]+":"+parts[4]+":"+parts[6],budget=q.Budget/1048576.0,usage=q.Usage/1048576.0};
            }finally{D3DKMTCloseAdapter(ref a.Handle);}
        }catch(EntryPointNotFoundException){return null;}
        catch(DllNotFoundException){return null;}
        finally{CloseHandle(handle);}
    }
    // Dedicated Usage can accumulate fictitious bytes (KB 4490156). Only use
    // the active counter name to locate the adapter; WDDM supplies the usage.
    static void VideoAdapters(System.Collections.Generic.Dictionary<int,string> counters){
        IntPtr q,c;
        if(PdhOpenQueryW(IntPtr.Zero,UIntPtr.Zero,out q)!=0)return;
        try{
            if(PdhAddEnglishCounterW(q,@"\GPU Process Memory(*)\Dedicated Usage",UIntPtr.Zero,out c)!=0||PdhCollectQueryData(q)!=0)return;
            uint bytes=0,count;
            const uint large=0x400;
            PdhGetFormattedCounterArrayW(c,large,ref bytes,out count,IntPtr.Zero);
            if(bytes==0||bytes>4194304)return;
            IntPtr buf=Marshal.AllocHGlobal((int)bytes);
            try{
                if(PdhGetFormattedCounterArrayW(c,large,ref bytes,out count,buf)!=0)return;
                int size=Marshal.SizeOf(typeof(Item));
                for(int i=0;i<count&&((i+1)*size)<=bytes;i++){
                    Item item=(Item)Marshal.PtrToStructure(IntPtr.Add(buf,i*size),typeof(Item));
                    if(item.Name==IntPtr.Zero||item.Status>1||item.Value<=0)continue;
                    string name=Marshal.PtrToStringUni(item.Name);
                    string[] parts=name.Split('_');
                    int id;
                    if(parts.Length<2||parts[0]!="pid"||!Int32.TryParse(parts[1],out id))continue;
                    // Never guess the adapter for a process using multiple devices.
                    counters[id]=counters.ContainsKey(id)?null:name;
                }
            }finally{Marshal.FreeHGlobal(buf);}
        }finally{PdhCloseQuery(q);}
    }
    static int Resources(string[] args){
        Perf p;
        if(!GetPerformanceInfo(out p,Marshal.SizeOf(typeof(Perf))))return 1;
        var mib=p.Page.ToUInt64()/1048576.0;
        var processes=new System.Collections.Generic.Dictionary<string,object>();
        var counters=new System.Collections.Generic.Dictionary<int,string>();
        int start=args.Length>1&&args[1].StartsWith("image:")?2:1;
        bool foreign=false;
        if(start==2){
            string image=Path.GetFileNameWithoutExtension(args[1].Substring(6));
            foreach(var proc in Process.GetProcessesByName(image)){
                using(proc)if(Array.IndexOf(args,proc.Id.ToString(CultureInfo.InvariantCulture),start)<0)foreign=true;
            }
        }
        if(args.Length>start)VideoAdapters(counters);
        for(int i=start;i<args.Length;i++){
            int id;
            if(!int.TryParse(args[i],out id))return 64;
            try{
                using(var proc=Process.GetProcessById(id)){
                    string counter;counters.TryGetValue(id,out counter);
                    var local=LocalBudget(id,counter);
                    processes[args[i]]=new {ram=proc.WorkingSet64/1048576,commit=proc.PrivateMemorySize64/1048576,
                        vram=local==null?(double?)null:local.usage,local};
                }
            }catch(ArgumentException){}catch(Win32Exception){}
        }
        var json=new System.Web.Script.Serialization.JavaScriptSerializer();
        Console.WriteLine(json.Serialize(new {total=p.Physical.ToUInt64()*mib,free=p.Available.ToUInt64()*mib,
          limit=p.Limit.ToUInt64()*mib,commit=p.Commit.ToUInt64()*mib,foreign,processes}));
        return 0;
    }
    private static int Main(string[] args)
    {
        if(args.Length>0 && args[0]=="--resources")return Resources(args);
        if(args.Length==2 && args[0]=="--service")
        {
            ServiceBase.Run(new RenderHost(true,args[1]));return 0;
        }
        if(args.Length!=2 || args[0]!="--portable")return 64;
        RenderHost h=new RenderHost(false,args[1]);
        try{h.OnStart(new string[0]);h.finished.WaitOne();return 0;}
        catch(IOException){return 32;}
        catch(Exception ex){h.Note(ex.GetType().Name);return 1;}
    }
    private void Note(string msg)
    {
        try{
            lock(noteLock){
                if(File.Exists(logFile)&&new FileInfo(logFile).Length>2048000)File.WriteAllText(logFile,"");
                File.AppendAllText(logFile,DateTime.UtcNow.ToString("o")+" "+msg+Environment.NewLine,Encoding.UTF8);
            }
        }catch{}
    }
    protected override void OnStart(string[] args)
    {
        Directory.CreateDirectory(Path.Combine(home,"state"));
        Directory.CreateDirectory(Path.Combine(home,"logs"));
        owner=new FileStream(Path.Combine(home,"state","owner.lock"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);
        File.WriteAllText(Path.Combine(home,"state","guard.version"),"1");
        if(File.Exists(stopPath))File.Delete(stopPath);
        monitor=new Thread(Watch);
        monitor.IsBackground=true;
        monitor.Start();
    }
    protected override void OnStop()
    {
        stop.Set();
        try{File.WriteAllText(stopPath,pid.ToString(CultureInfo.InvariantCulture));}catch{}
        finished.WaitOne(17000);
    }
    protected override void OnShutdown(){OnStop();}
    // Record control events without taking any action on the job, UE or its connections.
    // Neither identity nor connecting client address is read.
    protected override void OnSessionChange(SessionChangeDescription change)
    {
        Note("desktop event="+change.Reason.ToString()+", session="+change.SessionId.ToString(CultureInfo.InvariantCulture));
    }
    private bool StopRequested()
    {
        if(stop.WaitOne(0))return true;
        try{return File.Exists(stopPath)&&File.ReadAllText(stopPath).Trim()==pid.ToString(CultureInfo.InvariantCulture);}
        catch{return false;}
    }
    private bool Rescuing(){
        try{
            using(var f=new FileStream(Path.Combine(home,"state","rescue.lock"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None))return false;
        }catch(IOException){return true;}
    }
    private bool rendererOwner,interrupted;
    private void Watch()
    {
        Note("host ready, scope="+(service?"SCM":"portable")+", session="+Process.GetCurrentProcess().SessionId+", pid="+pid);
        int faults=0;
        Mutex lease=null;
        try{
            lease=new Mutex(false,@"Global\StreamRenderEngine_RenderLease");
            rendererOwner=lease.WaitOne(0);
        }catch(AbandonedMutexException){rendererOwner=true;}
        catch(UnauthorizedAccessException){rendererOwner=false;}
        if(!rendererOwner)Note("GPU lease unavailable; management only");
        try{
            while(!StopRequested())
            {
                DateTime started=DateTime.UtcNow;
                if(Rescuing()){stop.WaitOne(250);continue;}
                interrupted=false;
                try{
                    using(var backend=new FileStream(Path.Combine(home,"state","backend.lock"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None)){
                        if(!Rescuing())RunChild();else interrupted=true;
                    }
                }
                catch(Win32Exception e){Note("native error "+e.NativeErrorCode);}
                catch(Exception e){Note("runtime failure "+e.GetType().Name);}
                if(StopRequested())break;
                if(interrupted||Rescuing()){faults=0;continue;}
                if((DateTime.UtcNow-started).TotalSeconds>120)faults=0;
                if(faults>=2){
                    Note("repeated supervisor failures; automatic retry suspended");
                    File.WriteAllText(Path.Combine(home,"state","pause.flag"),"supervisor");
                    break;
                }
                int seconds=Math.Min(60,2<<Math.Min(5,faults++));
                Note("supervisor stopped unexpectedly, restarting in "+seconds+"s");
                stop.WaitOne(seconds*1000);
            }
        }finally{if(rendererOwner)lease.ReleaseMutex();if(lease!=null)lease.Dispose();if(owner!=null)owner.Dispose();Note("host stopped");finished.Set();}
    }
    private void RunChild()
    {
        string exe=Path.Combine(bin,"node.exe");
        string root=Directory.GetParent(bin).FullName;
        string boot=Path.Combine(bin,"supervisor.cjs");
        if(!File.Exists(exe)||!File.Exists(boot))throw new FileNotFoundException();
        string command="\""+exe+"\" --no-warnings --experimental-sqlite \""+boot+"\" --root \""+root+"\" --home \""+home+"\""+(service?" --service":"")+
            (rendererOwner?" --render-owner":"")+" --windows-session "+Process.GetCurrentProcess().SessionId.ToString(CultureInfo.InvariantCulture);
        IntPtr job=CreateJobObject(IntPtr.Zero,null);
        if(job==IntPtr.Zero)throw new Win32Exception();
        PI proc=new PI();
        bool owned=false;
        try{
            ExtendedLimit info=new ExtendedLimit();
            info.BasicLimitInformation.LimitFlags=0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if(!SetInformationJobObject(job,9,ref info,(uint)Marshal.SizeOf(typeof(ExtendedLimit))))throw new Win32Exception();
            SI startup=new SI();startup.cb=(uint)Marshal.SizeOf(typeof(SI));
            if(!CreateProcess(exe,new StringBuilder(command),IntPtr.Zero,IntPtr.Zero,false,0x08000004,IntPtr.Zero,bin,ref startup,out proc))throw new Win32Exception();
            if(!AssignProcessToJobObject(job,proc.hProcess))throw new Win32Exception();
            owned=true;
            if(ResumeThread(proc.hThread)==0xffffffff)throw new Win32Exception();
            Note("supervisor started pid="+proc.dwProcessId);
            string heartbeat=Path.Combine(home,"state","host.alive");
            DateTime deadline=DateTime.UtcNow.AddSeconds(130);
            int stopping=0;
            while(WaitForSingleObject(proc.hProcess,1000)==258)
            {
                if(Rescuing()){interrupted=true;Note("native rescue: closing owned job");break;}
                if(StopRequested())
                {
                    if(++stopping>13)break;
                }else if(DateTime.UtcNow>deadline){
                    DateTime last=File.GetLastWriteTimeUtc(heartbeat);
                    if((DateTime.UtcNow-last).TotalSeconds>90){Note("supervisor heartbeat timeout");break;}
                    deadline=DateTime.UtcNow.AddSeconds(12);
                }
            }
            uint code;
            if(GetExitCodeProcess(proc.hProcess,out code))Note("supervisor status="+code);
        }finally{
            if(owned&&WaitForSingleObject(proc.hProcess,0)==258){
                TerminateJobObject(job,1);
                if(WaitForSingleObject(proc.hProcess,6000)==258){
                    File.WriteAllText(Path.Combine(home,"state","pause.flag"),"job timeout");
                    Note("job termination timeout; rendering suspended");
                }
            }
            if(!owned&&proc.hProcess!=IntPtr.Zero)TerminateProcess(proc.hProcess,1);
            if(proc.hThread!=IntPtr.Zero)CloseHandle(proc.hThread);
            if(proc.hProcess!=IntPtr.Zero)CloseHandle(proc.hProcess);
            CloseHandle(job);
            // The backend interlock is held until the job has been closed.
        }
    }
    [StructLayout(LayoutKind.Sequential)]struct BasicLimit{
        public long PerProcessUserTimeLimit,PerJobUserTimeLimit;
        public uint LimitFlags;public UIntPtr MinimumWorkingSetSize,MaximumWorkingSetSize;
        public uint ActiveProcessLimit;public UIntPtr Affinity;public uint PriorityClass,SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]struct Io{public ulong ReadOperationCount,WriteOperationCount,OtherOperationCount,ReadTransferCount,WriteTransferCount,OtherTransferCount;}
    [StructLayout(LayoutKind.Sequential)]struct ExtendedLimit{public BasicLimit BasicLimitInformation;public Io IoInfo;public UIntPtr ProcessMemoryLimit,JobMemoryLimit,PeakProcessMemoryUsed,PeakJobMemoryUsed;}
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct SI{
        public uint cb;public string lpReserved,lpDesktop,lpTitle;
        public uint dwX,dwY,dwXSize,dwYSize,dwXCountChars,dwYCountChars,dwFillAttribute,dwFlags;
        public ushort wShowWindow,cbReserved2;public IntPtr lpReserved2,hStdInput,hStdOutput,hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]struct PI{public IntPtr hProcess,hThread;public uint dwProcessId,dwThreadId;}
    [DllImport("kernel32.dll",SetLastError=true)]static extern bool TerminateJobObject(IntPtr job,uint code);
    [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)]static extern IntPtr CreateJobObject(IntPtr a,string b);
    [DllImport("kernel32.dll",SetLastError=true)]static extern bool SetInformationJobObject(IntPtr a,int b,ref ExtendedLimit c,uint d);
    [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)]static extern bool CreateProcess(string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref SI si,out PI pi);
    [DllImport("kernel32.dll",SetLastError=true)]static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll",SetLastError=true)]static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll",SetLastError=true)]static extern uint WaitForSingleObject(IntPtr h,uint ms);
    [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetExitCodeProcess(IntPtr h,out uint code);
    [DllImport("kernel32.dll",SetLastError=true)]static extern bool TerminateProcess(IntPtr h,uint code);
    [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
}
