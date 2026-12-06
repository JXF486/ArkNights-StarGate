$src = @'
[DllImport("wininet.dll", SetLastError = true)]
public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);
'@
$type = Add-Type -MemberDefinition $src -Name WinInetRefresh -Namespace ProxyRefresh -PassThru
[void]$type::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0)   # INTERNET_OPTION_SETTINGS_CHANGED
[void]$type::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)   # INTERNET_OPTION_REFRESH
Write-Output 'WinINET proxy settings refreshed.'