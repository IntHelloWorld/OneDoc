# Static inbox worker. Request values arrive through stdin. Never interpolate
# data into a command, use PowerShell pipelines for it or print diagnostics.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
try {
    [void][Reflection.Assembly]::Load('System.Net.Http, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')
    $address = [Console]::In.ReadLine()
    $token = [Console]::In.ReadLine()
    $body = [Convert]::FromBase64String([Console]::In.ReadLine())
    $limit = [int][Console]::In.ReadLine()
    if (!$address -or !$body.Length -or $limit -le 0) { exit 15 }

    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    [Net.ServicePointManager]::Expect100Continue = $false
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseProxy = $false
    $handler.UseCookies = $false
    $handler.PreAuthenticate = $false
    $handler.UseDefaultCredentials = $false
    $handler.Credentials = $null
    $handler.ClientCertificateOptions = [Net.Http.ClientCertificateOption]::Manual
    $handler.AutomaticDecompression = [Net.DecompressionMethods]::None
    $handler.MaxResponseHeadersLength = 32
    $client = [Net.Http.HttpClient]::new($handler)
    $client.MaxResponseContentBufferSize = $limit
    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, $address)
    $request.Content = [Net.Http.ByteArrayContent]::new($body)
    $request.Content.Headers.ContentType = [Net.Http.Headers.MediaTypeHeaderValue]::new('application/json')
    $request.Content.Headers.ContentType.CharSet = 'utf-8'
    if ($token.Length) {
        $request.Headers.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $token)
    }
    $response = $client.SendAsync($request, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
    $code = [int]$response.StatusCode
    if ($code -eq 401 -or $code -eq 403) { exit 10 }
    if ($code -eq 429) { exit 11 }
    if ($code -ne 200) { exit 12 }

    $length = $response.Content.Headers.ContentLength
    if ($length -gt $limit -or $response.Content.Headers.ContentEncoding.Count -gt 0) { exit 13 }
    $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
    $out = [Console]::OpenStandardOutput()
    $buffer = [byte[]]::new(16384)
    $total = 0
    while ($true) {
        $read = $stream.Read($buffer, 0, [Math]::Min($buffer.Length, $limit - $total + 1))
        if ($read -eq 0) { break }
        $total += $read
        if ($total -gt $limit) { exit 13 }
        $out.Write($buffer, 0, $read)
    }
    if ($null -ne $length -and $length -ne $total) { exit 13 }
    $out.Flush()
} catch {
    exit 15
}
exit 0
