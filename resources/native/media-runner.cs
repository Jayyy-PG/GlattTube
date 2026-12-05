// Windows-only containment boundary. Built locally by build-media-runner.cjs.
// Never starts a window: JOB_LIST makes ownership atomic with process creation.
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;

[DataContract] public class Request {
 [DataMember] public string bin;
 [DataMember] public string[] args;
 [DataMember] public string secret;
 [DataMember] public int timeoutMs;
 [DataMember] public string output;
 [DataMember] public string publication;
 [DataMember] public bool cleanupOnFailure;
}
public class MediaRunner {
 [StructLayout(LayoutKind.Sequential)] struct FileInfo {public uint attributes;public System.Runtime.InteropServices.ComTypes.FILETIME created,access,write;public uint volume,sizeHigh,sizeLow,links,indexHigh,indexLow;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern IntPtr CreateFile(string file,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(IntPtr file,out FileInfo info);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool SetFileInformationByHandle(IntPtr file,int kind,ref uint flags,uint size);
 static bool DeleteOwned(string path){
  IntPtr file=CreateFile(path,0x80010000,3,IntPtr.Zero,3,0x00200000,IntPtr.Zero);if(file==new IntPtr(-1))return false;
  try{FileInfo actual,owned;if(!GetFileInformationByHandle(file,out actual)||!GetFileInformationByHandle(GetStdHandle(-11),out owned)||(owned.indexHigh|owned.indexLow)==0||(actual.attributes&0x410)!=0||actual.volume!=owned.volume||actual.indexHigh!=owned.indexHigh||actual.indexLow!=owned.indexLow)return false;
   uint flags=3;return SetFileInformationByHandle(file,21,ref flags,4); // DELETE|POSIX, same pinned handle; unsupported FS fails closed.
  }finally{CloseHandle(file);}
 }
 [StructLayout(LayoutKind.Sequential)] struct IO { public ulong a,b,c,d,e,f; }
 [StructLayout(LayoutKind.Sequential)] struct Basic {public long time1,time2;public uint flags;public UIntPtr min,max;public uint active;public UIntPtr affinity;public uint priority,scheduling;}
 [StructLayout(LayoutKind.Sequential)] struct Limits {public Basic basic;public IO io;public UIntPtr processMemory,jobMemory,peakProcess,peakJob;}
 [StructLayout(LayoutKind.Sequential)] struct Accounting {public long a,b,c,d;public uint faults,total,active,terminated;}
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Startup {public int cb;public string reserved,desktop,title;public uint x,y,xs,ys,xc,yc,fill,flags;public short show,reserved2;public IntPtr bytes,input,output,error;}
 [StructLayout(LayoutKind.Sequential)] struct StartupEx {public Startup startup;public IntPtr attributes;}
 [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {public IntPtr process,thread;public uint pid,tid;}
 [StructLayout(LayoutKind.Sequential)] struct Security {public int length;public IntPtr descriptor;[MarshalAs(UnmanagedType.Bool)]public bool inherit;}
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref Limits info,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,out Accounting info,uint size,IntPtr len);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,uint flags,ref UIntPtr size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,UIntPtr size,IntPtr previous,IntPtr returned);
 [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool IsProcessInJob(IntPtr process,IntPtr job,out bool member);
 [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool DuplicateHandle(IntPtr source,IntPtr handle,IntPtr target,out IntPtr copy,uint access,bool inherit,uint options);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern bool CreateProcessW(string app,StringBuilder command,IntPtr p,IntPtr t,bool inherit,uint flags,IntPtr env,string cwd,ref StartupEx startup,out ProcessInfo info);
 [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint ms);
 [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CreatePipe(out IntPtr read,out IntPtr write,ref Security security,uint size);
 [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr h,uint mask,uint flags);
 [DllImport("kernel32.dll")] static extern bool WriteFile(IntPtr h,byte[] bytes,uint len,out uint written,IntPtr overlap);
 static Exception Error(){return new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());}
 static string Quote(string value){var b=new StringBuilder("\"");int slashes=0;foreach(char c in value){if(c=='\\'){slashes++;continue;}if(c=='"')b.Append('\\',slashes*2+1);else b.Append('\\',slashes);slashes=0;b.Append(c);}return b.Append('\\',slashes*2).Append('"').ToString();}
 static int Main(){
  Console.InputEncoding=new UTF8Encoding(false);Console.OutputEncoding=new UTF8Encoding(false);
  var pins=new List<IntPtr>();IntPtr job=IntPtr.Zero,read=IntPtr.Zero,write=IntPtr.Zero;ProcessInfo child=new ProcessInfo();Request request=null;bool closed=false;int code=125;bool cancelled=false,timedOut=false;
  try{
   string line=Console.ReadLine();if(line==null||line.Length>131072)throw new Exception("Missing/bounded request");
   using(var bytes=new MemoryStream(Encoding.UTF8.GetBytes(line)))request=(Request)new DataContractJsonSerializer(typeof(Request)).ReadObject(bytes);
   if(request==null||request.timeoutMs<1||request.timeoutMs>3600000||!Path.IsPathRooted(request.bin)||request.args==null||request.secret==null)throw new Exception("Invalid request");
   if(request.output!=null){
    // Lock every ancestor against rename/reparse changes, then lock the output
    // name against replacement. Compare to the EXCLUSIVELY CREATED inherited
    // stdout handle: a foreign replacement is rejected before FFmpeg can run.
    var dirs=new List<string>();for(string dir=Path.GetDirectoryName(request.output);!String.IsNullOrEmpty(dir);dir=Path.GetDirectoryName(dir))dirs.Add(dir);
    dirs.Reverse();foreach(string dir in dirs){IntPtr pin=CreateFile(dir,0x80000000,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);if(pin==new IntPtr(-1))throw Error();pins.Add(pin);FileInfo info;if(!GetFileInformationByHandle(pin,out info)||(info.attributes&0x400)!=0)throw new Exception("Output ancestor is not a regular directory");}
    IntPtr file=CreateFile(request.output,0xc0000000,3,IntPtr.Zero,3,0x00200000,IntPtr.Zero);if(file==new IntPtr(-1))throw Error();pins.Add(file);FileInfo actual,owned;
    if(!GetFileInformationByHandle(file,out actual)||!GetFileInformationByHandle(GetStdHandle(-11),out owned)||(owned.indexHigh|owned.indexLow)==0||(actual.attributes&0x410)!=0||actual.volume!=owned.volume||actual.indexHigh!=owned.indexHigh||actual.indexLow!=owned.indexLow)throw new Exception("Output identity changed or unavailable");
   }
   job=CreateJobObject(IntPtr.Zero,null);if(job==IntPtr.Zero)throw Error();
   var limits=new Limits();limits.basic.flags=0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, no breakaway.
   if(!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(Limits))))throw Error();
   var security=new Security{length=Marshal.SizeOf(typeof(Security)),inherit=true};
   if(!CreatePipe(out read,out write,ref security,0)||!SetHandleInformation(write,1,0))throw Error();
   var command=new StringBuilder(Quote(request.bin));foreach(var arg in request.args)command.Append(' ').Append(Quote(arg));
   IntPtr attributes=IntPtr.Zero,jobValue=IntPtr.Zero,handleValue=IntPtr.Zero,childOutput=IntPtr.Zero,childError=IntPtr.Zero;bool initialized=false;
   try{
    UIntPtr bytes=UIntPtr.Zero;
    if(InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref bytes)||Marshal.GetLastWin32Error()!=122||bytes.ToUInt64()==0||bytes.ToUInt64()>1048576)throw Error();
    attributes=Marshal.AllocHGlobal((int)bytes.ToUInt64());
    if(!InitializeProcThreadAttributeList(attributes,2,0,ref bytes))throw Error();initialized=true;
    // Value buffers must outlive the attribute list. The Job handle is NOT
    // inheritable: a child must never keep KILL_ON_JOB_CLOSE ownership alive.
    jobValue=Marshal.AllocHGlobal(IntPtr.Size);Marshal.WriteIntPtr(jobValue,job);
    if(!UpdateProcThreadAttribute(attributes,0,new IntPtr(0x2000d),jobValue,new UIntPtr((uint)IntPtr.Size),IntPtr.Zero,IntPtr.Zero))throw Error();
    IntPtr self=GetCurrentProcess();
    if(!DuplicateHandle(self,GetStdHandle(-11),self,out childOutput,0,true,2)||!DuplicateHandle(self,GetStdHandle(-12),self,out childError,0,true,2))throw Error();
    handleValue=Marshal.AllocHGlobal(IntPtr.Size*3);var inherited=new[]{read,childOutput,childError};for(int i=0;i<3;i++)Marshal.WriteIntPtr(handleValue,i*IntPtr.Size,inherited[i]);
    if(!UpdateProcThreadAttribute(attributes,0,new IntPtr(0x20002),handleValue,new UIntPtr((uint)(IntPtr.Size*3)),IntPtr.Zero,IntPtr.Zero))throw Error();
    var start=new StartupEx{startup=new Startup{cb=Marshal.SizeOf(typeof(StartupEx)),flags=0x100,input=read,output=childOutput,error=childError},attributes=attributes};
    // CREATE_NO_WINDOW|EXTENDED_STARTUPINFO_PRESENT|CREATE_SUSPENDED.
    // Unsupported APIs or incompatible parent Jobs fail here, with no fallback.
    if(!CreateProcessW(request.bin,command,IntPtr.Zero,IntPtr.Zero,true,0x08080004,IntPtr.Zero,null,ref start,out child))throw Error();
    // Atomic creation complete.
   }finally{
    if(initialized)DeleteProcThreadAttributeList(attributes);
    foreach(var p in new[]{attributes,jobValue,handleValue})if(p!=IntPtr.Zero)Marshal.FreeHGlobal(p);
    foreach(var h in new[]{childOutput,childError})if(h!=IntPtr.Zero)CloseHandle(h);
   }
   bool member;if(!IsProcessInJob(child.process,job,out member)||!member)throw new Exception("Atomic Job membership unavailable");
   var watch=System.Diagnostics.Stopwatch.StartNew();int cancel=0;
   new Thread(()=>{try{Console.ReadLine();}catch{}Interlocked.Exchange(ref cancel,1);}){IsBackground=true}.Start();
   if(ResumeThread(child.thread)==0xffffffff)throw Error();
   while(WaitForSingleObject(child.process,25)==258){
    if(Interlocked.CompareExchange(ref cancel,0,0)!=0||watch.ElapsedMilliseconds>=request.timeoutMs){
     cancelled=true;timedOut=watch.ElapsedMilliseconds>=request.timeoutMs;
     uint written;WriteFile(write,Encoding.ASCII.GetBytes("q\n"),2,out written,IntPtr.Zero);
     WaitForSingleObject(child.process,500);break;
    }
   }
   uint exit;if(GetExitCodeProcess(child.process,out exit)&&exit!=259)code=(int)exit;
   if(!TerminateJobObject(job,1))throw Error(); // also remove descendants after a normal parent exit.
   var drain=System.Diagnostics.Stopwatch.StartNew();
   while(true){Accounting state;if(!QueryInformationJobObject(job,1,out state,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero))throw Error();if(state.active==0){closed=true;break;}if(drain.ElapsedMilliseconds>5000)throw new Exception("Job closure unconfirmed");Thread.Sleep(10);}
   bool published=false,cleaned=false;
   if(request.output!=null){
    // A successful cache image stays under its exclusively created unique name.
    // The caller publishes only its closed identity receipt to SQLite. No rename
    // or replacement is needed, including on filesystems without safe hardlinks.
    CloseHandle(pins[pins.Count-1]);pins.RemoveAt(pins.Count-1);
    // Release the non-delete-share file pin only after exclusive publication;
    // reopen with DELETE and compare to the still-held original stdout handle.
    if(request.cleanupOnFailure&&(code!=0||cancelled)){cleaned=DeleteOwned(request.output);}
   }
   Console.Error.WriteLine("GT_TREE_CLOSED:"+request.secret+":"+code+":"+(cancelled?"1":"0")+":"+(timedOut?"1":"0")+":"+(published?"1":"0")+":"+(cleaned?"1":"0"));
  }catch(Exception e){Console.Error.WriteLine("Media runner: "+e.Message);if(child.process==IntPtr.Zero&&request!=null&&request.secret!=null){closed=true;Console.Error.WriteLine("GT_TREE_CLOSED:"+request.secret+":125:0:0");}}
  finally{
   if(child.process!=IntPtr.Zero&&!closed){if(job!=IntPtr.Zero)TerminateJobObject(job,125);WaitForSingleObject(child.process,5000);}
   foreach(var h in new[]{read,write,child.thread,child.process,job})if(h!=IntPtr.Zero)CloseHandle(h);
   foreach(var h in pins)CloseHandle(h);
  }
  return closed?0:125; // process exit alone is deliberately not a closure receipt.
 }
}
