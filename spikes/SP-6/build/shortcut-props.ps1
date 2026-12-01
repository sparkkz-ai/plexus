# Reads or sets AppUserModelID and ToastActivatorCLSID on a .lnk through IPropertyStore.
# -Mode get prints one JSON object. -Mode set writes -Clsid (and -AppId when given).
param(
  [Parameter(Mandatory = $true)][ValidateSet('get', 'set')][string]$Mode,
  [Parameter(Mandatory = $true)][string]$Link,
  [string]$Clsid,
  [string]$AppId
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class LnkProps {
  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  public struct PROPERTYKEY { public Guid fmtid; public uint pid; }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROPVARIANT {
    public ushort vt; public ushort r1; public ushort r2; public ushort r3;
    public IntPtr p; public IntPtr p2;
  }

  [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
  class ShellLink {}

  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
  interface IPropertyStore {
    [PreserveSig] int GetCount(out uint c);
    [PreserveSig] int GetAt(uint i, out PROPERTYKEY k);
    [PreserveSig] int GetValue(ref PROPERTYKEY k, out PROPVARIANT v);
    [PreserveSig] int SetValue(ref PROPERTYKEY k, ref PROPVARIANT v);
    [PreserveSig] int Commit();
  }

  static readonly Guid Fmt = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
  const ushort VT_LPWSTR = 31;
  const ushort VT_CLSID = 72;

  static void Check(int hr) { if (hr != 0) Marshal.ThrowExceptionForHR(hr); }

  static object Open(string path) {
    object link = new ShellLink();
    ((IPersistFile)link).Load(path, 2);
    return link;
  }

  public static void Set(string path, string appId, string clsid) {
    object link = Open(path);
    IPropertyStore store = (IPropertyStore)link;
    if (!String.IsNullOrEmpty(appId)) {
      PROPERTYKEY k = new PROPERTYKEY(); k.fmtid = Fmt; k.pid = 5;
      PROPVARIANT v = new PROPVARIANT(); v.vt = VT_LPWSTR; v.p = Marshal.StringToCoTaskMemUni(appId);
      Check(store.SetValue(ref k, ref v));
    }
    if (!String.IsNullOrEmpty(clsid)) {
      PROPERTYKEY k = new PROPERTYKEY(); k.fmtid = Fmt; k.pid = 26;
      IntPtr mem = Marshal.AllocCoTaskMem(16);
      Marshal.Copy(new Guid(clsid).ToByteArray(), 0, mem, 16);
      PROPVARIANT v = new PROPVARIANT(); v.vt = VT_CLSID; v.p = mem;
      Check(store.SetValue(ref k, ref v));
    }
    Check(store.Commit());
    ((IPersistFile)link).Save(path, true);
  }

  public static string Get(string path, uint pid) {
    object link = Open(path);
    IPropertyStore store = (IPropertyStore)link;
    PROPERTYKEY k = new PROPERTYKEY(); k.fmtid = Fmt; k.pid = pid;
    PROPVARIANT v;
    Check(store.GetValue(ref k, out v));
    if (v.vt == VT_LPWSTR && v.p != IntPtr.Zero) return Marshal.PtrToStringUni(v.p);
    if (v.vt == VT_CLSID && v.p != IntPtr.Zero) return ((Guid)Marshal.PtrToStructure(v.p, typeof(Guid))).ToString("B").ToUpper();
    return null;
  }
}
'@
if ($Mode -eq 'set') {
  [LnkProps]::Set($Link, $AppId, $Clsid)
} else {
  [pscustomobject]@{
    link = $Link
    target = (New-Object -ComObject WScript.Shell).CreateShortcut($Link).TargetPath
    appUserModelId = [LnkProps]::Get($Link, 5)
    toastActivatorClsid = [LnkProps]::Get($Link, 26)
  } | ConvertTo-Json -Compress
}
