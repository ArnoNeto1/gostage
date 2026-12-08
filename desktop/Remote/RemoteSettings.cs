using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

[assembly: InternalsVisibleTo("GoStage.Desktop.Tests")]

namespace GoStage.Desktop.Remote;

/// <summary>
/// Configuração do controle remoto pelo celular (remote.json na pasta de dados do app): ligado ou não,
/// o token do link/QR e se algum celular já conectou alguma vez. Arquivo faltando ou inválido = padrão
/// (desligado, sem token).
/// </summary>
internal sealed class RemoteSettings
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
    };

    [JsonPropertyName("enabled")]
    public bool Enabled { get; set; }

    [JsonPropertyName("token")]
    public string Token { get; set; } = "";

    /// <summary>Porta da última vez que ligou (0 = nenhuma): tentada primeiro para o QR não mudar.</summary>
    [JsonPropertyName("port")]
    public int Port { get; set; }

    [JsonPropertyName("everConnected")]
    public bool EverConnected { get; set; }

    /// <summary>Lê o arquivo; qualquer falha (faltando, corrompido, JSON de outro tipo) devolve o padrão.</summary>
    public static RemoteSettings Load(string path)
    {
        try
        {
            var s = JsonSerializer.Deserialize<RemoteSettings>(File.ReadAllText(path, Encoding.UTF8), JsonOptions);
            if (s == null) return new RemoteSettings();
            s.Token ??= "";
            return s;
        }
        catch (Exception)
        {
            return new RemoteSettings();
        }
    }

    /// <summary>Escrita atômica: grava num .tmp ao lado e troca pelo arquivo final.</summary>
    public void Save(string path)
    {
        var tmp = path + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(this, JsonOptions), new UTF8Encoding(false));
        File.Move(tmp, path, overwrite: true);
    }

    /// <summary>Token novo: 128 bits aleatórios em base64url (22 caracteres, sem preenchimento).</summary>
    public static string NewToken()
    {
        var bytes = RandomNumberGenerator.GetBytes(16);
        return Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }

    /// <summary>Comparação em tempo constante. Token vazio ou ausente nunca confere.</summary>
    public static bool TokenEquals(string? a, string b)
    {
        if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b)) return false;
        return CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(a), Encoding.UTF8.GetBytes(b));
    }
}
