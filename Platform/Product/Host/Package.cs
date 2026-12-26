using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

// Copy only files explicitly listed in the product inventory, checking hashes at both ends.
// The inventory detects damage. Operators still have to verify the origin of offline media.
internal static class Package
{
    public const string Manifest="Config\\release.sha256";
    static readonly StringComparison CI=StringComparison.OrdinalIgnoreCase;
    public static string Join(string root,string name){
        string basePath=Path.GetFullPath(root).TrimEnd('\\')+"\\";
        string value=Path.GetFullPath(Path.Combine(basePath,name));
        if(!value.StartsWith(basePath,CI)||value.Length<=basePath.Length)throw new IOException("文件超出运行目录。");
        return value;
    }
    public static string CheckRoot(string root){
        string p=Path.GetFullPath(root).TrimEnd('\\');
        if(p.StartsWith(@"\\")||p.Length<4||!Directory.Exists(p))throw new IOException("请选择本地磁盘上已解压的完整程序目录。");
        for(DirectoryInfo f=new DirectoryInfo(p);f!=null;f=f.Parent)
            if((f.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException("程序目录不能包含重解析点。");
        return p;
    }
    public static string Hash(string f){
        using(FileStream stream=new FileStream(f,FileMode.Open,FileAccess.Read,FileShare.Read,1048576,FileOptions.SequentialScan))
        using(SHA256 sha=SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
    }
    public static Dictionary<string,string> Entries(string root){
        var map=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        string manifest=Join(root,Manifest);
        if(!File.Exists(manifest)||new FileInfo(manifest).Length>8388608)throw new InvalidDataException("缺少本地版本清单。");
        foreach(string line in File.ReadAllLines(manifest,Encoding.UTF8)){
            if(String.IsNullOrWhiteSpace(line))continue;
            if(line.Length<67||line.Substring(64,2)!="  "||!Regex.IsMatch(line.Substring(0,64),"^[a-fA-F0-9]{64}$"))throw new InvalidDataException("清单格式有误。");
            string key=line.Substring(66).Replace('/','\\');
            if(key.IndexOfAny(new char[]{'<','>','|','?',':','*','"','\0'})>=0||Path.IsPathRooted(key)||
                !(key=="渲染服务管理器.exe"||key.StartsWith("Services\\",CI)||key.StartsWith("Renderer\\",CI)||key.StartsWith("Dashboard\\",CI)||key.StartsWith("Config\\",CI))||
                map.ContainsKey(key)||key.Equals(Manifest,CI))throw new InvalidDataException("清单包含重复或非法文件。");
            foreach(string part in key.Split('\\'))if(part.Length==0||part.Trim()!=part||part.EndsWith("."))throw new InvalidDataException("清单路径格式有误。");
            string file=Join(root,key);
            if(!File.Exists(file)||(File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException("缺失或引用了外部文件 "+key);
            CheckRoot(Path.GetDirectoryName(file));
            map.Add(key,line.Substring(0,64));
        }
        foreach(string key in new[]{"渲染服务管理器.exe","Services\\RenderHost.exe","Services\\ManageServer.exe","Services\\node.exe",
          "Services\\supervisor.cjs","Services\\MediaRelay.exe","Services\\Desktop\\RenderConsole.exe","Services\\Desktop\\resources\\app.asar","Config\\project.json"})
            if(!map.ContainsKey(key))throw new InvalidDataException("交付清单缺少 "+key);
        return map;
    }
    public static int Verify(string root,string dest=null){
        root=CheckRoot(root);
        var files=Entries(root);
        long size=0;
        foreach(var item in files)size+=new FileInfo(Join(root,item.Key)).Length;
        if(dest!=null){
            if(Directory.Exists(dest))throw new IOException("不能覆盖已安装的版本。");
            if(new DriveInfo(Path.GetPathRoot(dest)).AvailableFreeSpace<size+536870912)throw new IOException("安装磁盘剩余空间不足。");
            Directory.CreateDirectory(dest); CheckRoot(dest);
        }
        foreach(var item in files){
            string f=Join(root,item.Key);
            if(dest!=null){
                string target=Join(dest,item.Key);
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                File.Copy(f,target,false);
                f=target;
            }
            if(!Hash(f).Equals(item.Value,CI))throw new InvalidDataException("文件校验失败 "+item.Key+"，请重新解压并核对总包哈希。");
        }
        if(dest!=null)File.Copy(Join(root,Manifest),Join(dest,Manifest),false);
        return files.Count;
    }
}
