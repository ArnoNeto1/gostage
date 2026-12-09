using System.Text.RegularExpressions;

namespace GoStage.Desktop.Projector;

/// <summary>Cópia recusada com motivo para o operador (texto em português, mostrado como está).</summary>
internal sealed class MediaStoreException : Exception
{
    public MediaStoreException(string message) : base(message)
    {
    }
}

/// <summary>
/// Pasta <c>midia</c> dos vídeos do telão (Program.MediaFolder): o app copia o vídeo para cá, para tocar
/// mesmo se o pendrive sair. Fica fora da cópia de segurança (.zip). Os nomes são gerados pela página
/// (id + extensão) e conferidos aqui: nada fora da pasta, nada que não seja vídeo.
/// </summary>
internal sealed partial class MediaStore
{
    /// <summary>Folga exigida além do tamanho do vídeo: o disco nunca fica cheio no meio do evento.</summary>
    private const long SpareBytes = 1024L * 1024 * 1024;

    private const int BufferSize = 1024 * 1024;
    private const long Megabyte = 1024 * 1024;

    /// <summary>Sufixo da cópia em andamento: só vira o nome final quando termina inteira.</summary>
    private const string PartialSuffix = ".parcial";

    private readonly string _folder;
    private readonly Func<string, long> _freeBytes;
    private readonly Func<DateTime> _now;

    /// <param name="folder">Pasta dos vídeos (criada na primeira cópia).</param>
    /// <param name="freeBytes">Espaço livre no disco da pasta (recebe a pasta).</param>
    /// <param name="now">Hora atual em UTC (comparada com a última gravação dos arquivos).</param>
    public MediaStore(string folder, Func<string, long> freeBytes, Func<DateTime> now)
    {
        _folder = folder;
        _freeBytes = freeBytes;
        _now = now;
    }

    [GeneratedRegex("^[A-Za-z0-9_-]{1,64}\\.(mp4|m4v|mov|webm)$", RegexOptions.CultureInvariant)]
    private static partial Regex NamePattern();

    /// <summary>Nome aceito na pasta: letras, números, "-" e "_" (até 64) e extensão de vídeo.</summary>
    public static bool IsValidName(string? fileName) => fileName is not null && NamePattern().IsMatch(fileName);

    private static void Validate(string fileName)
    {
        if (!IsValidName(fileName)) throw new ArgumentException("Nome de arquivo de vídeo inválido.", nameof(fileName));
    }

    /// <summary>
    /// Copia o vídeo para a pasta com o nome dado. Grava em "nome.parcial" e só renomeia no fim: um app
    /// fechado no meio nunca deixa um vídeo cortado com o nome certo. Devolve o tamanho em bytes.
    /// </summary>
    public async Task<long> CopyAsync(string sourcePath, string fileName, IProgress<double> progress, CancellationToken ct)
    {
        Validate(fileName);
        var size = new FileInfo(sourcePath).Length;
        Directory.CreateDirectory(_folder);
        var free = _freeBytes(_folder);
        if (free < size + SpareBytes)
        {
            var missing = (size + SpareBytes - free + Megabyte - 1) / Megabyte;
            throw new MediaStoreException($"Sem espaço no disco: faltam {missing} MB.");
        }

        var target = Path.Combine(_folder, fileName);
        var partial = target + PartialSuffix;
        try
        {
            await using (var input = new FileStream(sourcePath, FileMode.Open, FileAccess.Read, FileShare.Read, BufferSize, useAsync: true))
            await using (var output = new FileStream(partial, FileMode.Create, FileAccess.Write, FileShare.None, BufferSize, useAsync: true))
            {
                var buffer = new byte[BufferSize];
                long copied = 0;
                var lastReported = 0.0;
                int read;
                while ((read = await input.ReadAsync(buffer, ct)) > 0)
                {
                    await output.WriteAsync(buffer.AsMemory(0, read), ct);
                    copied += read;
                    var fraction = size == 0 ? 1.0 : (double)copied / size;
                    // Uma mensagem a cada 1% (ou mais): a página não fica inundada num vídeo grande.
                    if (fraction < 1.0 && fraction - lastReported >= 0.01)
                    {
                        lastReported = fraction;
                        progress.Report(fraction);
                    }
                }
                ct.ThrowIfCancellationRequested();
            }
            File.Move(partial, target, overwrite: true);
        }
        catch
        {
            TryDelete(partial);
            throw;
        }
        progress.Report(1.0);
        return size;
    }

    /// <summary>Vídeos completos da pasta (sem as cópias em andamento e sem arquivos estranhos).</summary>
    public IReadOnlyList<string> List()
    {
        if (!Directory.Exists(_folder)) return Array.Empty<string>();
        return Directory.EnumerateFiles(_folder)
            .Select(Path.GetFileName)
            .Where(IsValidName)
            .Select(name => name!)
            .ToList();
    }

    /// <summary>O vídeo com este nome está na pasta?</summary>
    public bool Exists(string fileName)
    {
        Validate(fileName);
        return File.Exists(Path.Combine(_folder, fileName));
    }

    /// <summary>
    /// Apaga os vídeos que nenhum evento usa (fora de <paramref name="keep"/>) e as cópias interrompidas,
    /// quando gravados há mais de <paramref name="grace"/>: um vídeo recém-importado ou uma linha apagada
    /// que o Desfazer ainda pode trazer de volta ficam. Arquivo em uso (tocando) fica para a próxima.
    /// Devolve quantos apagou.
    /// </summary>
    public int Cleanup(IReadOnlySet<string> keep, TimeSpan grace)
    {
        if (!Directory.Exists(_folder)) return 0;
        var limit = _now() - grace;
        var deleted = 0;
        foreach (var path in Directory.EnumerateFiles(_folder).ToList())
        {
            var name = Path.GetFileName(path);
            var partial = name.EndsWith(PartialSuffix, StringComparison.Ordinal);
            var video = partial ? name[..^PartialSuffix.Length] : name;
            if (!IsValidName(video)) continue;
            if (!partial && keep.Contains(video)) continue;
            if (File.GetLastWriteTimeUtc(path) > limit) continue;
            if (TryDelete(path)) deleted++;
        }
        return deleted;
    }

    private static bool TryDelete(string path)
    {
        try
        {
            if (!File.Exists(path)) return false;
            File.Delete(path);
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }
}
