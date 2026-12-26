using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
using System.Security.Cryptography;
using System.Reflection;
[assembly: AssemblyTitle("渲染服务管理器")]
[assembly: AssemblyDescription("Windows 渲染服务图形控制台")]
[assembly: AssemblyProduct("渲染服务管理器")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
internal static class Launcher
{
    static bool NeedsRuntime()
    {
        foreach(string name in new[]{"VCRUNTIME140.dll","VCRUNTIME140_1.dll","MSVCP140.dll"})
        {
            string f=Path.Combine(Environment.SystemDirectory,name);
            if(!File.Exists(f))return true;
            var info=FileVersionInfo.GetVersionInfo(f);
            if(info.FileMajorPart<14||info.FileMajorPart==14&&info.FileMinorPart<44)return true;
        }
        return false;
    }
    // This is the interactive launcher only. No installer or dialog is ever opened by the service.
    static bool Prerequisite(string root)
    {
        if(BundledRuntime.Digest.Length==0||!NeedsRuntime())return true;
        string file=Path.Combine(root,BundledRuntime.Relative);
        var choice=MessageBox.Show("没有检测到所需的 Microsoft Visual C++ x64 运行库。要打开随附的安装程序吗？\n\n请核对发布者为 Microsoft Corporation。Windows 可能要求管理员许可。选择“否”可只打开管理面板，渲染程序可能无法启动。",
            "渲染服务管理器 · 运行环境",MessageBoxButtons.YesNoCancel,MessageBoxIcon.Information,MessageBoxDefaultButton.Button2);
        if(choice!=DialogResult.Yes)return choice==DialogResult.No;
        try{
            using(var f=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.Read))
            using(var sha=SHA256.Create()){
                var hash=BitConverter.ToString(sha.ComputeHash(f)).Replace("-","");
                if(!String.Equals(hash,BundledRuntime.Digest,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("随包运行库校验未通过。请重新解压原始交付包。");
                using(var prerequisite=Process.Start(new ProcessStartInfo(file,"/install /norestart"){UseShellExecute=true,WorkingDirectory=Path.GetDirectoryName(file)})){
                    prerequisite.WaitForExit();
                    if(prerequisite.ExitCode==3010)throw new InvalidOperationException("运行库已安装。请在允许的维护时间重启系统，然后重新打开管理器。");
                    if(NeedsRuntime())throw new InvalidOperationException("未检测到可用的 Visual C++ x64 运行库。请稍后重新打开管理器。");
                }
            }
            return true;
        }catch(Exception ex){
            MessageBox.Show(ex.Message,"渲染服务管理器 · 运行环境",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            return false;
        }
    }
    [STAThread]
    static int Main()
    {
        string root=AppDomain.CurrentDomain.BaseDirectory;
        string app=Path.Combine(root,"Services","Desktop","RenderConsole.exe");
        try{
            if(!File.Exists(app)||!File.Exists(Path.Combine(root,"Config","project.json"))) throw new FileNotFoundException();
            if(!Prerequisite(root))return 2;
            Process.Start(new ProcessStartInfo(app){UseShellExecute=false,WorkingDirectory=Path.GetDirectoryName(app)});
            return 0;
        }catch(Exception ex){
            MessageBox.Show("无法打开控制台。请完整解压运行目录，确认 Services 与 Config 在管理器的同一目录。\n\n"+ex.Message,
                "渲染服务管理器",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            return 1;
        }
    }
}
