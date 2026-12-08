using System.Net.Sockets;
using System.Text;

namespace GoStage.Desktop.Remote;

/// <summary>Leitura e escrita do HTTP mínimo do servidor do celular (uma resposta por conexão).</summary>
internal static class RemoteHttp
{
    private static readonly TimeSpan HeadTimeout = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan LingerTimeout = TimeSpan.FromSeconds(2);

    public static bool IsUpgrade(HttpRequest req, out string key)
    {
        key = req.Headers.TryGetValue("Sec-WebSocket-Key", out var k) ? k : "";
        return req.Headers.TryGetValue("Upgrade", out var upgrade) && upgrade.Equals("websocket", StringComparison.OrdinalIgnoreCase)
            && req.Headers.TryGetValue("Connection", out var connection)
            && connection.Split(',').Any(t => t.Trim().Equals("Upgrade", StringComparison.OrdinalIgnoreCase))
            && req.Headers.TryGetValue("Sec-WebSocket-Version", out var version) && version == "13"
            && key.Length > 0;
    }

    /// <summary>Lê até a linha em branco, em no máximo 10 s. Null = conexão caiu; HeadLength -1 = grande demais.</summary>
    public static async Task<(byte[] Buf, int HeadLength, int Count)?> ReadHeadAsync(Stream stream, CancellationToken ct)
    {
        var buf = new byte[HttpRequest.MaxHeadBytes];
        int count = 0;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(HeadTimeout);
        while (count < buf.Length)
        {
            int n = await stream.ReadAsync(buf.AsMemory(count), timeout.Token).ConfigureAwait(false);
            if (n == 0) return null;
            int from = Math.Max(0, count - 3);
            count += n;
            int end = buf.AsSpan(from, count - from).IndexOf("\r\n\r\n"u8);
            if (end >= 0) return (buf, from + end + 4, count);
        }
        return (buf, -1, count);
    }

    /// <summary>
    /// Resposta sem ter lido o pedido inteiro: depois dela, descarta o que o celular ainda mandar (sem
    /// interpretar) até ele fechar, para o Windows não cortar a resposta com um reset.
    /// </summary>
    public static async Task RespondAndLingerAsync(Stream stream, TcpClient tcp, int code, string reason, CancellationToken ct)
    {
        await WriteAsync(stream, Plain(code, reason), ct).ConfigureAwait(false);
        tcp.Client.Shutdown(SocketShutdown.Send);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(LingerTimeout);
        var sink = new byte[1024];
        for (int total = 0; total < HttpRequest.MaxHeadBytes;)
        {
            int n = await stream.ReadAsync(sink, timeout.Token).ConfigureAwait(false);
            if (n == 0) return;
            total += n;
        }
    }

    public static async Task<byte[]?> ReadFileAsync(string path, CancellationToken ct)
    {
        try
        {
            return await File.ReadAllBytesAsync(path, ct).ConfigureAwait(false);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    public static async Task WriteAsync(Stream stream, byte[] data, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(HeadTimeout);
        await stream.WriteAsync(data, timeout.Token).ConfigureAwait(false);
    }

    public static byte[] Plain(int code, string reason) =>
        Response(code, reason, "text/plain; charset=utf-8", Encoding.UTF8.GetBytes($"{code} {reason}"), "no-store");

    public static byte[] Response(int code, string reason, string contentType, byte[] body, string cache, string extraHeaders = "")
    {
        var head = Encoding.ASCII.GetBytes(
            $"HTTP/1.1 {code} {reason}\r\nContent-Type: {contentType}\r\nContent-Length: {body.Length}\r\n" +
            $"Cache-Control: {cache}\r\nX-Content-Type-Options: nosniff\r\n{extraHeaders}Connection: close\r\n\r\n");
        var all = new byte[head.Length + body.Length];
        head.CopyTo(all, 0);
        body.CopyTo(all, head.Length);
        return all;
    }

    public static string ContentType(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".js" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".woff2" => "font/woff2",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".webm" => "video/webm",
        ".mp4" => "video/mp4",
        _ => "application/octet-stream",
    };
}
