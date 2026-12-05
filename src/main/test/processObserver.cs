// Disposable CLI-only test observer. Its outer Job contains even RED orphans.
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
[DataContract] public class ObserveRequest {
 [DataMember] public string wrapper;
 [DataMember] public string input;
 [DataMember] public string marker;
 [DataMember] public string sentinel;
 [DataMember] public bool cancel;
 [DataMember] public string secondary;
 [DataMember] public bool restrictParent;
}
public class ProcessObserver {
 [StructLayout(LayoutKind.Sequential)] struct IO { public ulong a,b,c,d,e,f; }
 [StructLayout(LayoutKind.Sequential)] struct Basic {public long a,b;public uint flags;public UIntPtr min,max;public uint active;public UIntPtr affinity;public uint priority,scheduling;}
 [StructLayout(LayoutKind.Sequential)] struct Limits {public Basic basic;public IO io;public UIntPtr a,b,c,d;}
 [StructLayout(LayoutKind.Sequential)] struct Accounting {public long a,b,c,d;public uint faults,total,active,terminated;}
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Startup {public int cb;public string reserved,desktop,title;public uint a,b,c,d,e,f,g,flags;public short show,reserved2;public IntPtr bytes,input,output,error;}
 [StructLayout(LayoutKind.Sequential)] struct Extended {public Startup startup;public IntPtr attributes;}
 [StructLayout(LayoutKind.Sequential)] struct PI {public IntPtr process,thread;public uint pid,tid;}
 [StructLayout(LayoutKind.Sequential)] struct Security {public int length;public IntPtr descriptor;[MarshalAs(UnmanagedType.Bool)] public bool inherit;}
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr a,string n);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr j,int k,ref Limits l,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr j,int k,out Accounting state,uint size,IntPtr length);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr p,int n,uint f,ref UIntPtr size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr p,uint f,IntPtr key,IntPtr v,UIntPtr size,IntPtr old,IntPtr len);
 [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr p);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcessW(string a,StringBuilder c,IntPtr p,IntPtr t,bool inherit,uint flags,IntPtr env,string cwd,ref Extended s,out PI result);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CreatePipe(out IntPtr r,out IntPtr w,ref Security s,uint n);
 [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr h,uint mask,uint flags);
 [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
 [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32.dll")] static extern bool DuplicateHandle(IntPtr p,IntPtr h,IntPtr target,out IntPtr copy,uint access,bool inherit,uint options);
 [DllImport("kernel32.dll")] static extern bool WriteFile(IntPtr h,byte[] data,uint len,out uint n,IntPtr o);
 [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr p,uint ms);
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr p,out long created,out long exit,out long kernel,out long user);
 [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr p,uint code);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CreateFile(string path,uint access,uint share,ref Security security,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll")] static extern bool GetHandleInformation(IntPtr h,out uint flags);
 static Exception Error(){return new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());}
 class Observation {public bool survived,matched;public uint pid;public long created;}
 static Observation Observe(string marker){
  var result=new Observation();if(String.IsNullOrEmpty(marker)||!File.Exists(marker))return result;
  var parts=File.ReadAllText(marker).Split(',');result.pid=uint.Parse(parts[0]);long expected=long.Parse(parts[1]);IntPtr handle=OpenProcess(0x101001,false,result.pid);
  if(handle==IntPtr.Zero){if(Marshal.GetLastWin32Error()!=87)throw Error();return result;}
  try{long exit,kernel,user;if(!GetProcessTimes(handle,out result.created,out exit,out kernel,out user))throw Error();result.matched=result.created==expected;
   if(result.matched){result.survived=WaitForSingleObject(handle,200)==258;if(result.survived&&(!TerminateProcess(handle,99)||WaitForSingleObject(handle,5000)!=0))throw Error();}
   return result;
  }finally{CloseHandle(handle);}
 }
 static int Main(string[] args){
  if(args.Length==3&&args[0]=="--handle"){uint flags;File.WriteAllText(args[2],GetHandleInformation(new IntPtr(long.Parse(args[1])),out flags)?"inherited":"absent");return 0;}
  if(args.Length==2&&args[0]=="--linger"){long c,e,k,u;if(!GetProcessTimes(GetCurrentProcess(),out c,out e,out k,out u))throw Error();File.WriteAllText(args[1],System.Diagnostics.Process.GetCurrentProcess().Id+","+c);Thread.Sleep(3000);return 0;}
  ObserveRequest request;using(var file=File.OpenRead(args[0]))request=(ObserveRequest)new DataContractJsonSerializer(typeof(ObserveRequest)).ReadObject(file);
  IntPtr job=IntPtr.Zero,list=IntPtr.Zero,jobValue=IntPtr.Zero,handles=IntPtr.Zero,read=IntPtr.Zero,write=IntPtr.Zero,output=IntPtr.Zero,error=IntPtr.Zero,sentinel=IntPtr.Zero,observed=IntPtr.Zero;PI wrapper=new PI();bool initialized=false;
  try{
   job=CreateJobObject(IntPtr.Zero,null);var limits=new Limits();limits.basic.flags=0x2000;
   if(request.restrictParent){limits.basic.flags|=8;limits.basic.active=1;}
   if(job==IntPtr.Zero||!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(Limits))))throw Error();
   var security=new Security{length=Marshal.SizeOf(typeof(Security)),inherit=true};
   if(!CreatePipe(out read,out write,ref security,0)||!SetHandleInformation(write,1,0))throw Error();
   IntPtr self=GetCurrentProcess();if(!DuplicateHandle(self,GetStdHandle(-11),self,out output,0,true,2)||!DuplicateHandle(self,GetStdHandle(-12),self,out error,0,true,2))throw Error();
   sentinel=CreateFile(request.sentinel,0x80000000,3,ref security,3,0,IntPtr.Zero);if(sentinel==new IntPtr(-1))throw Error();
   Environment.SetEnvironmentVariable("GT_TEST_HANDLE",sentinel.ToInt64().ToString());
   UIntPtr bytes=UIntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref bytes);list=Marshal.AllocHGlobal((int)bytes.ToUInt64());
   if(!InitializeProcThreadAttributeList(list,2,0,ref bytes))throw Error();initialized=true;
   jobValue=Marshal.AllocHGlobal(IntPtr.Size);Marshal.WriteIntPtr(jobValue,job);
   handles=Marshal.AllocHGlobal(IntPtr.Size*4);var inherited=new[]{read,output,error,sentinel};for(int i=0;i<4;i++)Marshal.WriteIntPtr(handles,i*IntPtr.Size,inherited[i]);
   if(!UpdateProcThreadAttribute(list,0,new IntPtr(0x2000d),jobValue,new UIntPtr((uint)IntPtr.Size),IntPtr.Zero,IntPtr.Zero)||!UpdateProcThreadAttribute(list,0,new IntPtr(0x20002),handles,new UIntPtr((uint)(IntPtr.Size*4)),IntPtr.Zero,IntPtr.Zero))throw Error();
   var start=new Extended{startup=new Startup{cb=Marshal.SizeOf(typeof(Extended)),flags=0x100,input=read,output=output,error=error},attributes=list};
   if(!CreateProcessW(request.wrapper,new StringBuilder("\""+request.wrapper+"\""),IntPtr.Zero,IntPtr.Zero,true,0x08080000,IntPtr.Zero,null,ref start,out wrapper))throw Error();
   byte[] input=Encoding.UTF8.GetBytes(request.input.Replace("@INHERIT_HANDLE@",sentinel.ToInt64().ToString())+"\n");uint written;if(!WriteFile(write,input,(uint)input.Length,out written,IntPtr.Zero)||written!=input.Length)throw Error();
   var deadline=System.Diagnostics.Stopwatch.StartNew();bool sent=false;
   while(WaitForSingleObject(wrapper.process,10)==258){
    if(request.cancel&&!sent&&deadline.ElapsedMilliseconds>350){sent=true;WriteFile(write,Encoding.ASCII.GetBytes("cancel\n"),7,out written,IntPtr.Zero);}
    if(deadline.ElapsedMilliseconds>12000)throw new Exception("Fixture wrapper timeout");
   }
   Accounting state;var draining=System.Diagnostics.Stopwatch.StartNew();do{if(!QueryInformationJobObject(job,1,out state,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero))throw Error();if(state.active==0)break;Thread.Sleep(10);}while(draining.ElapsedMilliseconds<300);
   var child=Observe(request.marker);var descendant=Observe(request.secondary);
   Console.Out.WriteLine("GT_OBSERVED:{\"survived\":"+child.survived.ToString().ToLowerInvariant()+",\"identityMatched\":"+child.matched.ToString().ToLowerInvariant()+",\"pid\":"+child.pid+",\"created\":\""+child.created+"\",\"descendantPid\":"+descendant.pid+",\"descendantSurvived\":"+descendant.survived.ToString().ToLowerInvariant()+",\"outerActiveAfterWrapper\":"+state.active+",\"wrapperClosed\":true}");return 0;
  }catch(Exception e){Console.Error.WriteLine(e);return 1;}
  finally{
   if(initialized)DeleteProcThreadAttributeList(list);foreach(var p in new[]{list,jobValue,handles})if(p!=IntPtr.Zero)Marshal.FreeHGlobal(p);
   foreach(var h in new[]{observed,read,write,output,error,sentinel,wrapper.thread,wrapper.process,job})if(h!=IntPtr.Zero&&h!=new IntPtr(-1))CloseHandle(h);
  }
 }
}
