const { execSync } = require('child_process');
const psScript = `
Add-Type @'
  using System;
  using System.Text;
  using System.Runtime.InteropServices;
  public class WinUtils {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  }
'@
[WinUtils]::EnumWindows({
    param($hwnd, $lparam)
    $sb = New-Object System.Text.StringBuilder 256
    [WinUtils]::GetWindowText($hwnd, $sb, 256) | Out-Null
    $t = $sb.ToString()
    if ($t.Length -gt 0 -and [WinUtils]::IsWindowVisible($hwnd)) {
        Write-Output $t
    }
    return $true
}, [IntPtr]::Zero) | Out-Null
`;
const out = execSync('powershell -Command "' + psScript.replace(/"/g, '\\"') + '"', { encoding: 'utf8' });
console.log(out.split('\n').filter(x => x.trim().length > 0));
