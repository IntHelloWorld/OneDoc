# Internal, single-render worker for preflighted disposable DOCX copies.
# Run in a fresh Windows PowerShell STA. No callbacks to the app or preview cache.
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $InputFile,
    [Parameter(Mandatory)] [string] $PdfFile,
    [Parameter(Mandatory)] [string] $EnvironmentFile
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# Node can inherit an incompatible PowerShell 7 module search path.
$env:PSModulePath = Join-Path $PSHOME 'Modules'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$InputFile = [IO.Path]::GetFullPath($InputFile)
$PdfFile = [IO.Path]::GetFullPath($PdfFile)
$EnvironmentFile = [IO.Path]::GetFullPath($EnvironmentFile)
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') {
    throw 'Word automation requires an STA worker.'
}
if (![IO.File]::Exists($InputFile) -or [IO.Path]::GetExtension($InputFile) -ne '.docx' -or
    [IO.Path]::GetExtension($PdfFile) -ne '.pdf' -or [IO.Path]::GetExtension($EnvironmentFile) -ne '.json' -or
    (Test-Path -LiteralPath $PdfFile) -or (Test-Path -LiteralPath $EnvironmentFile)) {
    throw 'Expected an existing disposable DOCX and fresh PDF and JSON destinations.'
}

Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public sealed class WordWindow : IDisposable {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string className, string title);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr handle, out int processId);

    // The STA cannot run finally while blocked inside a modal COM call.
    // Keep the verified server handle open and never look up a PID to kill.
    private readonly Process server;
    private readonly Timer timer;
    public volatile bool TimedOut;
    public WordWindow(Process owned) {
        server = owned;
        if (server.Handle == IntPtr.Zero) throw new InvalidOperationException();
        timer = new Timer(TimeoutReached, null, 180000, Timeout.Infinite);
    }
    private void TimeoutReached(object state) {
        TimedOut = true;
        try {
            server.Refresh();
            if (!server.HasExited && server.MainWindowHandle == IntPtr.Zero)
                server.Kill();
        } catch (Exception e) {
            Console.Error.WriteLine("Word watchdog failed: " + e.Message);
        }
    }
    public void Dispose() { timer.Dispose(); }
}
'@

function Confirm-WordOwnership($Word, $PreviousIds) {
    $new = @([Diagnostics.Process]::GetProcessesByName('WINWORD') |
        Where-Object { $_.Id -notin $PreviousIds })
    if ($new.Count -ne 1 -or $Word.Name -ne 'Microsoft Word' -or
        $new[0].Path -ne (Join-Path $Word.Path 'WINWORD.EXE') -or
        $Word.Visible -ne $false -or $Word.UserControl -ne $false -or
        $Word.Documents.Count -ne 0 -or $Word.ProtectedViewWindows.Count -ne 0) {
        throw 'No unambiguous, empty and hidden Microsoft Word automation server.'
    }

    # Word.Application has no HWND. Correlate the empty server with its
    # hidden native window before changing settings, opening files or quitting.
    $originalCaption = $Word.Caption
    $title = [Guid]::NewGuid().ToString('N')
    try {
        $Word.Caption = $title
        $handle = [WordWindow]::FindWindow('OpusApp', $title)
        $ownerId = 0
        [void][WordWindow]::GetWindowThreadProcessId($handle, [ref]$ownerId)
        if ($ownerId -ne $new[0].Id) { throw 'Could not establish ownership of Word.' }
    } finally {
        $Word.Caption = $originalCaption
    }
    return $new[0]
}

function Get-FontHashes {
    $files = [ordered]@{}
    $locations = [ordered]@{
        machine = Join-Path $env:WINDIR 'Fonts'
        user = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\Fonts'
    }
    foreach ($scope in $locations.Keys) {
        $dir = $locations[$scope]
        if ($scope -eq 'user' -and !(Test-Path -LiteralPath $dir)) { continue }
        foreach ($file in Get-ChildItem -LiteralPath $dir -File -Force | Sort-Object Name) {
            if ($file.Extension -match '^\.(ttf|otf|ttc|otc|fon|fnt|pfb|pfm)$') {
                $files["$scope/$($file.Name)"] = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
            }
        }
    }
    if (!$files.Count) { throw 'No installed font files found.' }
    return $files
}

# Pin printing and refresh behavior. Word can persist Options across
# sessions, so restore every setting changed by this worker before quitting.
$policy = [ordered]@{
    UpdateLinksAtOpen = $false
    UpdateLinksAtPrint = $false
    UpdateFieldsAtPrint = $false
    UpdateFieldsWithTrackedChangesAtPrint = $false
    PrintFieldCodes = $false
    PrintHiddenText = $false
    PrintComments = $false
    PrintDrawingObjects = $true
    PrintDraft = $false
    PrintBackgrounds = $true
    PrintReverse = $false
}
$pdf = [ordered]@{
    ExportFormat = 17       # wdExportFormatPDF
    OpenAfterExport = $false
    OptimizeFor = 0         # wdExportOptimizeForPrint
    Range = 0               # wdExportAllDocument
    From = 1                # ignored for all-document range
    To = 1
    Item = 0                # wdExportDocumentContent, without markup
    IncludeDocProps = $false
    KeepIRM = $true
    CreateBookmarks = 0     # wdExportCreateNoBookmarks
    DocStructureTags = $true
    BitmapMissingFonts = $true
    UseISO19005_1 = $false
}

$before = @([Diagnostics.Process]::GetProcessesByName('WINWORD') | ForEach-Object Id)
$server = $null
$watchdog = $null
$document = $null
$restore = [ordered]@{}
$word = New-Object -ComObject Word.Application
try {
    $server = Confirm-WordOwnership $word $before
    $watchdog = [WordWindow]::new($server)
    $word.AutomationSecurity = 3 # msoAutomationSecurityForceDisable
    $word.DisplayAlerts = 0
    if ($word.AutomationSecurity -ne 3) { throw 'Could not disable Office macros.' }
    $options = $word.Options
    foreach ($name in $policy.Keys) {
        if ($options.$name -ne $policy[$name]) {
            $restore[$name] = $options.$name
            $options.$name = $policy[$name]
            if ($options.$name -ne $policy[$name]) { throw "Word refused option $name." }
        }
    }

    $metadata = [ordered]@{
        engine = $word.Name
        version = $word.Version
        build = $word.Build
        fileVersion = $server.FileVersion
        printer = $word.ActivePrinter
        fonts = @($word.FontNames | Sort-Object)
        fontFiles = Get-FontHashes
        options = $policy
        automationSecurity = [int]$word.AutomationSecurity
        fields = 'No explicit updates in any story. Word repaginates native layout fields.'
        pdf = $pdf
    }
    if (!$metadata.fileVersion -or !$metadata.build -or !$metadata.printer -or !$metadata.fonts.Count) {
        throw 'Incomplete Word rendering environment.'
    }

    # Reject password prompts and never request conversion, repair, recent
    # file registration, write access or visible windows.
    $reject = [Guid]::NewGuid().ToString('N')
    $skip = [Type]::Missing
    $openArgs = @(
        $InputFile, $false, $true, $false, $reject, $reject, $false, $reject,
        $reject, $skip, $skip, $false, $false, $skip, $true
    )
    $docs = $word.Documents
    $document = $docs.GetType().InvokeMember('OpenNoRepairDialog', 'InvokeMethod', $null, $docs, $openArgs)
    if (!$document.ReadOnly -or $document.FullName -ne $InputFile -or
        [int]$document.SaveFormat -notin @(12, 16, 24) -or $word.Documents.Count -ne 1) {
        throw 'Word did not open the expected single read-only DOCX.'
    }
    $document.Repaginate()
    $document.ExportAsFixedFormat(
        $PdfFile, $pdf.ExportFormat, $pdf.OpenAfterExport, $pdf.OptimizeFor,
        $pdf.Range, $pdf.From, $pdf.To, $pdf.Item, $pdf.IncludeDocProps,
        $pdf.KeepIRM, $pdf.CreateBookmarks, $pdf.DocStructureTags,
        $pdf.BitmapMissingFonts, $pdf.UseISO19005_1
    )
    if (!(Test-Path -LiteralPath $PdfFile -PathType Leaf) -or $word.ActivePrinter -ne $metadata.printer) {
        throw 'Word failed to export or the active printer changed.'
    }
} finally {
    try {
        if ($null -ne $document -and $document.FullName -eq $InputFile) {
            $document.GetType().InvokeMember('Close', 'InvokeMethod', $null, $document, @(0))
        }
    } finally {
        try {
            foreach ($name in $restore.Keys) { $options.$name = $restore[$name] }
        } finally {
            try {
                if ($null -ne $server) {
                    if ($word.UserControl -or $word.Visible -or $word.Documents.Count -ne 0 -or
                        $word.ProtectedViewWindows.Count -ne 0) {
                        throw 'Word is in use. Refusing to quit.'
                    }
                    $word.GetType().InvokeMember('Quit', 'InvokeMethod', $null, $word, @(0))
                }
            } finally {
                [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($word)
                if ($null -ne $watchdog) { $watchdog.Dispose() }
            }
        }
    }
}
if ($watchdog.TimedOut) { throw 'Word render timed out.' }
if (!$server.WaitForExit(10000)) { throw 'The owned Word instance did not exit.' }
[IO.File]::WriteAllText($EnvironmentFile, ($metadata | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
