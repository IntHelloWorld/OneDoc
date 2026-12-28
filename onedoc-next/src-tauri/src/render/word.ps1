# Fixed Windows PowerShell STA worker. The private directory is supplied by
# the parent process. No content or user path is evaluated as a command.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$root = [IO.Path]::GetFullPath($env:ONEDOC_NEXT_RENDER_DIR)
$inputFile = [IO.Path]::Combine($root, 'document.docx')
$pdfFile = [IO.Path]::Combine($root, 'preview.pdf')
$fontFile = [IO.Path]::Combine($root, 'fonts.json')
$copy = $null -ne $env:ONEDOC_NEXT_COPY_SEQUENCE
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA' -or
    ![IO.File]::Exists($inputFile) -or [IO.File]::Exists($pdfFile) -or [IO.File]::Exists($fontFile)) {
    exit 12
}

Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Threading;
using System.Runtime.InteropServices;

public sealed class WordWatch : IDisposable {
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    public static extern IntPtr FindWindow(string windowClass, string caption);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);

    private readonly Process owned;
    private readonly Timer timer;
    public volatile bool TimedOut;
    public WordWatch(Process server) {
        owned = server;
        if (owned.Handle == IntPtr.Zero) throw new InvalidOperationException();
        timer = new Timer(TimeoutReached, null, 45000, Timeout.Infinite);
    }
    private void TimeoutReached(object state) {
        TimedOut = true;
        // The STA may be blocked in a modal call. Only act on the retained
        // handle of the verified hidden server, never a name or recycled PID.
        try {
            owned.Refresh();
            if (!owned.HasExited && owned.MainWindowHandle == IntPtr.Zero) owned.Kill();
        } catch (Exception e) {
            Console.Error.WriteLine(e.Message);
        }
    }
    public void Dispose() { timer.Dispose(); }
}

public static class WordClipboard {
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr window);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
    [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern uint RegisterClipboardFormat(string name);
    [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr handle);

    // Word owns the OLE object. Request its delayed formats while the source
    // is live, without replacing the clipboard or dropping native formats.
    public static void FlushFormats(int serverId) {
        uint rtf = RegisterClipboardFormat("Rich Text Format");
        if (rtf == 0) throw new InvalidOperationException();
        for (int attempt = 0; !OpenClipboard(IntPtr.Zero); attempt++) {
            if (attempt >= 20) throw new InvalidOperationException();
            Thread.Sleep(25);
        }
        try {
            IntPtr owner = GetClipboardOwner();
            int pid = 0;
            if (owner != IntPtr.Zero) WordWatch.GetWindowThreadProcessId(owner, out pid);
            if (pid != serverId) throw new InvalidOperationException();
            foreach (uint format in new uint[] { rtf, 13 /* CF_UNICODETEXT */ }) {
                IntPtr handle = GetClipboardData(format);
                if (handle == IntPtr.Zero || GlobalSize(handle).ToUInt64() == 0)
                    throw new InvalidOperationException();
            }
        } finally {
            if (!CloseClipboard()) throw new InvalidOperationException();
        }
    }
}
'@

function Confirm-WordServer($Application, $PriorIds) {
    $new = @([Diagnostics.Process]::GetProcessesByName('WINWORD') |
        Where-Object { $_.Id -notin $PriorIds })
    if ($new.Count -ne 1 -or $Application.Name -ne 'Microsoft Word' -or
        $new[0].Path -ne (Join-Path $Application.Path 'WINWORD.EXE') -or
        $Application.Visible -ne $false -or $Application.UserControl -ne $false -or
        $Application.Documents.Count -ne 0 -or $Application.ProtectedViewWindows.Count -ne 0) {
        throw 'No unambiguous new hidden Word server.'
    }
    # An empty Word.Application has no HWND property. Correlate the hidden
    # OpusApp window with the single new process before configuring Word.
    $savedCaption = $Application.Caption
    $tag = [Guid]::NewGuid().ToString('N')
    try {
        $Application.Caption = $tag
        $handle = [WordWatch]::FindWindow('OpusApp', $tag)
        $ownerId = 0
        [void][WordWatch]::GetWindowThreadProcessId($handle, [ref]$ownerId)
        if ($ownerId -ne $new[0].Id) { throw 'Word process mismatch.' }
    } finally {
        $Application.Caption = $savedCaption
    }
    return $new[0]
}

$stage = 10
$server = $null
$watch = $null
$document = $null
$word = $null
try {
    $before = @([Diagnostics.Process]::GetProcessesByName('WINWORD') | ForEach-Object Id)
    $word = New-Object -ComObject Word.Application
    try {
        $stage = 11
        $server = Confirm-WordServer $word $before
        $watch = [WordWatch]::new($server)
        $word.AutomationSecurity = 3
        $word.DisplayAlerts = 0
        if ($word.AutomationSecurity -ne 3) { throw 'Unable to disable macros.' }

        if (!$copy) {
            $stage = 16
            $families = @($word.FontNames | ForEach-Object { [string]$_ })
            if (!$families.Count) { throw 'Word reported no fonts.' }
            [IO.File]::WriteAllText($fontFile, (ConvertTo-Json -InputObject $families -Compress), [Text.UTF8Encoding]::new($false))
        }

        $stage = 12
        $skip = [Type]::Missing
        $reject = [Guid]::NewGuid().ToString('N')
        $argsOpen = @(
            $inputFile, $false, $true, $false, $reject, $reject, $false, $reject,
            $reject, $skip, $skip, $false, $false, $skip, $true
        )
        $docs = $word.Documents
        $document = $docs.GetType().InvokeMember('OpenNoRepairDialog', 'InvokeMethod', $null, $docs, $argsOpen)
        if (!$document.ReadOnly -or $document.FullName -ne $inputFile -or
            [int]$document.SaveFormat -notin @(12, 16, 24) -or $docs.Count -ne 1) {
            throw 'Unexpected Word document.'
        }
        if ($copy) {
            $stage = 17
            $range = $document.Content
            $terminal = $document.Paragraphs.Last.Range
            if ($document.Sections.Count -ne 1 -or $terminal.Text -cne [string][char]13 -or
                $terminal.Start -le $range.Start -or $terminal.Start + 1 -ne $range.End -or
                $server.HasExited -or $word.Visible -or $word.UserControl) {
                throw 'Unexpected copy range or Word server.'
            }
            $range.End = $terminal.Start
            $stage = 19
            $expected = [uint32]$env:ONEDOC_NEXT_COPY_SEQUENCE
            if (!$expected -or [WordClipboard]::GetClipboardSequenceNumber() -ne $expected) {
                throw 'Clipboard changed.'
            }
            $stage = 17
            $range.Copy()
            [WordClipboard]::FlushFormats($server.Id)
        } else {
            $stage = 13
            $document.Repaginate()
            $document.ExportAsFixedFormat(
                $pdfFile, 17, $false, 0, 0, 1, 1, 0, $false, $true, 0, $true, $true, $false
            )
            if (![IO.File]::Exists($pdfFile)) { throw 'Missing PDF.' }
        }
    } finally {
        $failedAt = $stage
        $stage = 14
        try {
            if ($null -ne $server -and !$server.HasExited -and $null -ne $document -and
                $document.FullName -eq $inputFile -and !$word.Visible -and !$word.UserControl) {
                $document.GetType().InvokeMember('Close', 'InvokeMethod', $null, $document, @(0))
            }
        } finally {
            try {
                if ($null -ne $server -and !$server.HasExited) {
                    if ($word.Visible -or $word.UserControl -or $word.Documents.Count -ne 0 -or
                        $word.ProtectedViewWindows.Count -ne 0) {
                        throw 'Word is in use. Refusing to quit.'
                    }
                    $word.GetType().InvokeMember('Quit', 'InvokeMethod', $null, $word, @(0))
                }
            } finally {
                if ($null -ne $watch) { $watch.Dispose() }
                [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($word)
            }
        }
        if ($null -ne $server -and !$server.WaitForExit(10000)) { throw 'Word did not exit.' }
        $stage = $failedAt
    }
    if ($copy) {
        $stage = 18
        [WordClipboard]::FlushFormats(0)
    }
} catch {
    if ($null -ne $watch -and $watch.TimedOut) { exit 15 }
    exit $stage
}
if ($watch.TimedOut) { exit 15 }
exit 0
