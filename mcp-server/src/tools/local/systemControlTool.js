import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { emitToolStep } from '../../toolHelpers.js';

const execFileAsync = promisify(execFile);

const ALLOWED_SETTINGS_PAGES = {
  main: 'ms-settings:',
  wifi: 'ms-settings:network-wifi',
  bluetooth: 'ms-settings:bluetooth',
  display: 'ms-settings:display',
  sound: 'ms-settings:sound',
  apps: 'ms-settings:appsfeatures',
  privacy: 'ms-settings:privacy',
  battery: 'ms-settings:batterysaver'
};

async function runPowerShellJson(script, envVars = {}, timeout = 10000, stepLabel = 'Windows PowerShell') {
  await emitToolStep(`Preparing standard-user PowerShell script (${stepLabel})...`);
  await emitToolStep(`Executing PowerShell script on Windows host (${stepLabel})...`);
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      timeout,
      windowsHide: true,
      env: { ...process.env, ...envVars }
    }
  );
  await emitToolStep(`Completed Windows PowerShell execution (${stepLabel}).`);
  const trimmed = (stdout || '').trim();
  if (!trimmed) return {};
  return JSON.parse(trimmed);
}

/**
 * Queries standard-user system status: CPU/RAM, battery, Wi-Fi & Bluetooth radios, active SSID, theme, brightness.
 */
export async function getSystemStatus() {
  const totalMemGb = +(os.totalmem() / (1024 ** 3)).toFixed(1);
  const freeMemGb = +(os.freemem() / (1024 ** 3)).toFixed(1);
  const usedMemPct = Math.round(((os.totalmem() - os.freemem()) / os.totalmem()) * 100);

  const base = {
    platform: process.platform,
    hostname: os.hostname(),
    uptimeMinutes: Math.round(os.uptime() / 60),
    memory: { totalGb: totalMemGb, freeGb: freeMemGb, usedPercent: usedMemPct },
    cpuCores: os.cpus().length
  };

  if (process.platform !== 'win32') {
    return base;
  }

  const psScript = `
    $ErrorActionPreference = 'SilentlyContinue'
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
    function Await-WinRT($WinRtTask, $ResultType) {
      $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
      $netTask.Wait(-1) | Out-Null
      $netTask.Result
    }

    $radiosOut = @()
    try {
      [Windows.Devices.Radios.Radio, Windows.System.Devices, ContentType=WindowsRuntime] | Out-Null
      $radios = Await-WinRT ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
      foreach ($r in $radios) {
        $radiosOut += @{ name = $r.Name; kind = $r.Kind.ToString(); state = $r.State.ToString() }
      }
    } catch {}

    $battery = Get-CimInstance -ClassName Win32_Battery | Select-Object -First 1 EstimatedChargeRemaining, BatteryStatus
    $brightness = (Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness | Select-Object -First 1).CurrentBrightness
    $pers = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'
    $theme = if ($pers.AppsUseLightTheme -eq 0) { 'dark' } else { 'light' }

    $ssid = $null
    try {
      $wlan = (netsh wlan show interfaces) -join "\`n"
      if ($wlan -match '(?m)^\\s*SSID\\s*:\\s*(.+)$') { $ssid = $Matches[1].Trim() }
    } catch {}

    @{
      radios = $radiosOut
      battery = if ($battery) { @{ percent = $battery.EstimatedChargeRemaining; charging = ($battery.BatteryStatus -eq 2) } } else { $null }
      brightnessPercent = $brightness
      theme = $theme
      wifiSsid = $ssid
    } | ConvertTo-Json -Compress -Depth 4
  `;

  try {
    const details = await runPowerShellJson(psScript, {}, 10000, 'system & radio status query');
    return { ...base, ...details };
  } catch (err) {
    return { ...base, windowsDetailsError: err.message };
  }
}

/**
 * Toggles or sets Windows Wi-Fi or Bluetooth radio using standard-user WinRT Windows.Devices.Radios.Radio.
 */
export async function setWindowsRadio({ kind, action = 'toggle' }) {
  if (process.platform !== 'win32') {
    throw new Error('Radio toggles are only supported on Windows hosts.');
  }

  const normalizedKind = kind === 'wifi' ? 'WiFi' : 'Bluetooth';
  const normalizedAction = ['on', 'off', 'toggle'].includes(String(action).toLowerCase())
    ? String(action).toLowerCase()
    : 'toggle';

  const psScript = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
    function Await-WinRT($WinRtTask, $ResultType) {
      $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
      $netTask.Wait(-1) | Out-Null
      $netTask.Result
    }

    [Windows.Devices.Radios.Radio, Windows.System.Devices, ContentType=WindowsRuntime] | Out-Null
    [Windows.Devices.Radios.RadioAccessStatus, Windows.System.Devices, ContentType=WindowsRuntime] | Out-Null
    [Windows.Devices.Radios.RadioState, Windows.System.Devices, ContentType=WindowsRuntime] | Out-Null

    $access = Await-WinRT ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus])
    if ($access.ToString() -ne 'Allowed') {
      @{ success = $false; accessStatus = $access.ToString(); error = "Windows radio access status: $access" } | ConvertTo-Json -Compress
      exit 0
    }

    $radios = Await-WinRT ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
    $targetKind = $env:RUAN_RADIO_KIND
    $action = $env:RUAN_RADIO_ACTION
    $matched = @($radios | Where-Object { $_.Kind.ToString() -eq $targetKind })
    if ($matched.Count -eq 0) {
      @{ success = $false; error = "No $targetKind radio device was found on this computer." } | ConvertTo-Json -Compress
      exit 0
    }

    $radio = $matched[0]
    $prevState = $radio.State.ToString()
    $desired = if ($action -eq 'on') { [Windows.Devices.Radios.RadioState]::On }
               elseif ($action -eq 'off') { [Windows.Devices.Radios.RadioState]::Off }
               elseif ($prevState -eq 'On') { [Windows.Devices.Radios.RadioState]::Off }
               else { [Windows.Devices.Radios.RadioState]::On }

    $setResult = Await-WinRT ($radio.SetStateAsync($desired)) ([Windows.Devices.Radios.RadioAccessStatus])
    if ($setResult.ToString() -ne 'Allowed') {
      @{ success = $false; accessStatus = $setResult.ToString(); previousState = $prevState; error = "Windows denied changing $targetKind state ($setResult)." } | ConvertTo-Json -Compress
      exit 0
    }

    @{
      success = $true
      kind = $targetKind
      name = $radio.Name
      previousState = $prevState
      newState = $desired.ToString()
    } | ConvertTo-Json -Compress
  `;

  const result = await runPowerShellJson(
    psScript,
    {
      RUAN_RADIO_KIND: normalizedKind,
      RUAN_RADIO_ACTION: normalizedAction
    },
    10000,
    `WinRT ${normalizedKind} radio (${normalizedAction})`
  );

  if (!result.success) {
    const settingsPage = normalizedKind === 'WiFi' ? 'ms-settings:network-wifi' : 'ms-settings:bluetooth';
    return {
      ...result,
      kind: normalizedKind,
      fallbackSettingsUri: settingsPage,
      hint: `Standard-user radio toggle was blocked (${result.error || 'access restricted'}). You can ask Ruan to open Windows ${normalizedKind} Settings instead.`
    };
  }

  return result;
}

/**
 * Sets or adjusts Windows master audio volume/mute via CoreAudio COM (standard user).
 */
export async function setSystemVolume({ action = 'set', level } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('Volume control is only supported on Windows hosts.');
  }

  const act = String(action || 'set').toLowerCase();
  const numericLevel = typeof level === 'number' ? Math.max(0, Math.min(100, Math.round(level))) : 50;

  const psScript = `
    $code = @'
    using System;
    using System.Runtime.InteropServices;
    [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioEndpointVolume {
      int RegisterControlChangeNotify(IntPtr pNotify);
      int UnregisterControlChangeNotify(IntPtr pNotify);
      int GetChannelCount(out uint pnChannelCount);
      int SetMasterVolumeLevel(float fLevelDB, Guid pguidEventContext);
      int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
      int GetMasterVolumeLevel(out float pfLevelDB);
      int GetMasterVolumeLevelScalar(out float pfLevel);
      int SetChannelVolumeLevel(uint nChannel, float fLevelDB, Guid pguidEventContext);
      int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, Guid pguidEventContext);
      int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
      int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
      int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
      int GetMute(out bool pbMute);
    }
    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice {
      int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    }
    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator {
      int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
      int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
    }
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumeratorComObject {}
    public class RuanAudio {
      private static IAudioEndpointVolume GetVol() {
        var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
        IMMDevice dev;
        enumerator.GetDefaultAudioEndpoint(0, 1, out dev);
        Guid iid = typeof(IAudioEndpointVolume).GUID;
        object o;
        dev.Activate(ref iid, 23, IntPtr.Zero, out o);
        return (IAudioEndpointVolume)o;
      }
      public static string Apply(string action, int level) {
        var v = GetVol();
        float cur;
        v.GetMasterVolumeLevelScalar(out cur);
        bool muted;
        v.GetMute(out muted);
        int curPct = (int)Math.Round(cur * 100);
        if (action == "mute") { v.SetMute(true, Guid.Empty); muted = true; }
        else if (action == "unmute") { v.SetMute(false, Guid.Empty); muted = false; }
        else if (action == "up") { curPct = Math.Min(100, curPct + 10); v.SetMasterVolumeLevelScalar(curPct / 100.0f, Guid.Empty); v.SetMute(false, Guid.Empty); muted = false; }
        else if (action == "down") { curPct = Math.Max(0, curPct - 10); v.SetMasterVolumeLevelScalar(curPct / 100.0f, Guid.Empty); }
        else if (action == "set") { curPct = Math.Max(0, Math.Min(100, level)); v.SetMasterVolumeLevelScalar(curPct / 100.0f, Guid.Empty); if (curPct > 0) { v.SetMute(false, Guid.Empty); muted = false; } }
        return curPct + "|" + muted;
      }
    }
'@
    Add-Type -TypeDefinition $code
    $res = ([RuanAudio]::Apply($env:RUAN_VOL_ACTION, [int]$env:RUAN_VOL_LEVEL)).Split('|')
    @{ volumePercent = [int]$res[0]; muted = ($res[1] -eq 'True') } | ConvertTo-Json -Compress
  `;

  return await runPowerShellJson(
    psScript,
    {
      RUAN_VOL_ACTION: act,
      RUAN_VOL_LEVEL: String(numericLevel)
    },
    10000,
    `CoreAudio volume (${act})`
  );
}

/**
 * Sets or adjusts laptop screen brightness via WMI (standard user).
 */
export async function setScreenBrightness({ action = 'set', level } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('Brightness control is only supported on Windows hosts.');
  }

  const act = String(action || 'set').toLowerCase();
  const numericLevel = typeof level === 'number' ? Math.max(0, Math.min(100, Math.round(level))) : 70;

  const psScript = `
    $curObj = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness | Select-Object -First 1
    if (-not $curObj) {
      @{ success = $false; error = 'This display does not expose WMI brightness control (common on external monitors).' } | ConvertTo-Json -Compress
      exit 0
    }
    $cur = [int]$curObj.CurrentBrightness
    $act = $env:RUAN_BRI_ACTION
    $lvl = [int]$env:RUAN_BRI_LEVEL
    $target = if ($act -eq 'up') { [Math]::Min(100, $cur + 15) }
              elseif ($act -eq 'down') { [Math]::Max(5, $cur - 15) }
              else { [Math]::Max(0, [Math]::Min(100, $lvl)) }
    $methods = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods | Select-Object -First 1
    $methods | Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{ Timeout = 1; Brightness = $target } | Out-Null
    @{ success = $true; previousBrightness = $cur; brightnessPercent = $target } | ConvertTo-Json -Compress
  `;

  return await runPowerShellJson(
    psScript,
    {
      RUAN_BRI_ACTION: act,
      RUAN_BRI_LEVEL: String(numericLevel)
    },
    10000,
    `WMI screen brightness (${act})`
  );
}

/**
 * Sends standard Windows media transport virtual key events.
 */
export async function controlMediaPlayback({ action = 'play_pause' } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('Media playback controls are only supported on Windows hosts.');
  }

  const keyMap = {
    play_pause: 0xB3,
    next: 0xB0,
    previous: 0xB1,
    stop: 0xB2
  };
  const vk = keyMap[String(action).toLowerCase()];
  if (!vk) {
    throw new Error(`Unsupported media action '${action}'`);
  }

  const psScript = `
    Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, int dwExtraInfo);' -Name RuanKeys -Namespace Win32
    $vk = [byte][int]$env:RUAN_MEDIA_VK
    [Win32.RuanKeys]::keybd_event($vk, 0, 0, 0)
    [Win32.RuanKeys]::keybd_event($vk, 0, 2, 0)
    @{ sent = $true; action = $env:RUAN_MEDIA_ACTION } | ConvertTo-Json -Compress
  `;

  return await runPowerShellJson(
    psScript,
    {
      RUAN_MEDIA_VK: String(vk),
      RUAN_MEDIA_ACTION: String(action)
    },
    10000,
    `media playback key (${action})`
  );
}

/**
 * Switches Windows light or dark personalization theme for the current user.
 */
export async function setWindowsTheme({ mode = 'dark' } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('Theme switching is only supported on Windows hosts.');
  }

  const val = String(mode).toLowerCase() === 'light' ? 1 : 0;
  const psScript = `
    $path = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'
    $v = [int]$env:RUAN_THEME_VAL
    Set-ItemProperty -Path $path -Name AppsUseLightTheme -Value $v
    Set-ItemProperty -Path $path -Name SystemUsesLightTheme -Value $v
    @{ theme = if ($v -eq 0) { 'dark' } else { 'light' } } | ConvertTo-Json -Compress
  `;

  return await runPowerShellJson(
    psScript,
    { RUAN_THEME_VAL: String(val) },
    10000,
    `Windows ${mode} theme registry`
  );
}

/**
 * Opens a whitelisted Windows Settings URI.
 */
export async function openWindowsSettings({ page = 'main' } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('Windows Settings URIs are only supported on Windows.');
  }
  const uri = ALLOWED_SETTINGS_PAGES[String(page).toLowerCase()];
  if (!uri) {
    throw new Error(`Unsupported settings page '${page}'. Allowed: ${Object.keys(ALLOWED_SETTINGS_PAGES).join(', ')}`);
  }

  await emitToolStep(`Opening Windows Settings page (${uri})...`);
  await execFileAsync('explorer.exe', [uri], { windowsHide: false }).catch(() => {});
  return { opened: true, page, uri };
}

/**
 * Performs a safe standard-user power/session action (lock or sleep).
 */
export async function triggerSystemPower({ action } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('System power controls are only supported on Windows.');
  }
  const act = String(action || '').toLowerCase();
  if (act === 'lock') {
    await emitToolStep('Invoking Windows LockWorkStation API (rundll32)...');
    await execFileAsync('rundll32.exe', ['user32.dll,LockWorkStation'], { windowsHide: true });
    return { action: 'lock', executed: true };
  }
  if (act === 'sleep') {
    await emitToolStep('Invoking Windows SetSuspendState API (rundll32)...');
    await execFileAsync('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], { windowsHide: true });
    return { action: 'sleep', executed: true };
  }
  throw new Error(`Unsupported power action '${action}'. Only 'lock' and 'sleep' are allowed.`);
}

