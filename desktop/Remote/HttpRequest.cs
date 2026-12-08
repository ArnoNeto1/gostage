using System.Text;

namespace GoStage.Desktop.Remote;

/// <summary>
/// Pedido HTTP/1.1 já lido (só a linha inicial e os cabeçalhos) e a regra de quais arquivos de
/// assets\ o servidor do celular pode entregar.
/// </summary>
internal sealed class HttpRequest
{
    /// <summary>Cabeçalho maior que isto é recusado.</summary>
    public const int MaxHeadBytes = 8 * 1024;

    private static readonly string[] AssetExtensions = { ".js", ".css", ".woff2", ".svg", ".png", ".webm", ".mp4" };

    public string Method { get; }
    public string Path { get; }
    public IReadOnlyDictionary<string, string> Query { get; }
    public IReadOnlyDictionary<string, string> Headers { get; }

    private HttpRequest(string method, string path, IReadOnlyDictionary<string, string> query, IReadOnlyDictionary<string, string> headers)
    {
        Method = method; Path = path; Query = query; Headers = headers;
    }

    /// <summary>Lê o cabeçalho (até a linha em branco). Mal formado ou grande demais = null.</summary>
    public static HttpRequest? Parse(ReadOnlySpan<byte> head)
    {
        if (head.Length > MaxHeadBytes) return null;
        string text = Encoding.Latin1.GetString(head);
        int end = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
        if (end >= 0) text = text.Substring(0, end);

        var lines = text.Split("\r\n");
        var parts = lines[0].Split(' ');
        if (parts.Length != 3 || parts[0].Length == 0 || !parts[2].StartsWith("HTTP/", StringComparison.Ordinal)) return null;
        string target = parts[1];
        if (!target.StartsWith('/')) return null;

        string path = target, queryText = "";
        int q = target.IndexOf('?');
        if (q >= 0) { path = target.Substring(0, q); queryText = target.Substring(q + 1); }

        var query = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var pair in queryText.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            int eq = pair.IndexOf('=');
            string k = eq < 0 ? pair : pair.Substring(0, eq);
            string v = eq < 0 ? "" : pair.Substring(eq + 1);
            query[Uri.UnescapeDataString(k)] = Uri.UnescapeDataString(v);
        }

        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (int i = 1; i < lines.Length; i++)
        {
            if (lines[i].Length == 0) continue;
            int colon = lines[i].IndexOf(':');
            if (colon <= 0) return null;
            headers[lines[i].Substring(0, colon).Trim()] = lines[i].Substring(colon + 1).Trim();
        }

        return new HttpRequest(parts[0], path, query, headers);
    }

    /// <summary>
    /// Só entrega "/assets/nome" com extensão conhecida: devolve o caminho completo dentro de
    /// webRoot\assets, ou null. Decodifica o percent antes de conferir; recusa "..", "\", ":" e barra extra.
    /// </summary>
    public static string? SafeAssetPath(string webRoot, string path)
    {
        const string prefix = "/assets/";
        if (!path.StartsWith(prefix, StringComparison.Ordinal)) return null;

        // Uri.UnescapeDataString não lança em escapes inválidos: deixa o "%" no texto, e o "%" é recusado abaixo.
        string name = Uri.UnescapeDataString(path.Substring(prefix.Length));

        if (name.Length == 0 || name.Contains("..") || name.IndexOfAny(new[] { '/', '\\', ':', '%', '\0' }) >= 0) return null;
        foreach (char c in name) if (c < 0x20) return null;

        string ext = System.IO.Path.GetExtension(name);
        if (!AssetExtensions.Contains(ext, StringComparer.OrdinalIgnoreCase)) return null;

        string assetsDir = System.IO.Path.GetFullPath(System.IO.Path.Combine(webRoot, "assets"));
        string full = System.IO.Path.GetFullPath(System.IO.Path.Combine(assetsDir, name));
        // O Windows apara espaços e pontos no fim e resolve nomes especiais: o resultado tem de ficar
        // dentro de assets\ e com o nome pedido.
        if (!string.Equals(System.IO.Path.GetDirectoryName(full), assetsDir, StringComparison.OrdinalIgnoreCase)) return null;
        if (!string.Equals(System.IO.Path.GetFileName(full), name, StringComparison.Ordinal)) return null;
        return full;
    }
}
