using GoStage.Desktop.Projector;
using Xunit;

namespace GoStage.Desktop.Tests;

public sealed class MediaStoreTests : IDisposable
{
    private const long OneGb = 1024L * 1024 * 1024;

    private readonly string _root = Path.Combine(Path.GetTempPath(), "gostage-midia-" + Guid.NewGuid().ToString("N"));
    private readonly string _folder;
    private readonly DateTime _now = new(2026, 12, 9, 12, 0, 0, DateTimeKind.Utc);

    public MediaStoreTests()
    {
        _folder = Path.Combine(_root, "midia");
        Directory.CreateDirectory(_root);
    }

    public void Dispose()
    {
        try
        {
            Directory.Delete(_root, recursive: true);
        }
        catch (IOException)
        {
            // Pasta temporária: o Windows limpa depois.
        }
    }

    /// <summary>Progresso síncrono (o Progress&lt;T&gt; do .NET entrega depois, por outra thread).</summary>
    private sealed class SyncProgress : IProgress<double>
    {
        public readonly List<double> Values = new();
        public Action<double>? OnReport;

        public void Report(double value)
        {
            Values.Add(value);
            OnReport?.Invoke(value);
        }
    }

    private MediaStore Store(long freeBytes = 100 * OneGb) => new(_folder, _ => freeBytes, () => _now);

    private string Source(int bytes)
    {
        var path = Path.Combine(_root, "origem-" + Guid.NewGuid().ToString("N") + ".mp4");
        var data = new byte[bytes];
        new Random(7).NextBytes(data);
        File.WriteAllBytes(path, data);
        return path;
    }

    private string Put(string name, TimeSpan age)
    {
        Directory.CreateDirectory(_folder);
        var path = Path.Combine(_folder, name);
        File.WriteAllBytes(path, new byte[] { 1, 2, 3 });
        File.SetLastWriteTimeUtc(path, _now - age);
        return path;
    }

    [Fact]
    public async Task copy_writes_file_and_reports_progress_to_1()
    {
        var source = Source(3 * 1024 * 1024 + 123);
        var progress = new SyncProgress();

        var size = await Store().CopyAsync(source, "abc-1.mp4", progress, CancellationToken.None);

        Assert.Equal(3 * 1024 * 1024 + 123, size);
        Assert.Equal(File.ReadAllBytes(source), File.ReadAllBytes(Path.Combine(_folder, "abc-1.mp4")));
        Assert.Equal(1.0, progress.Values[^1]);
        Assert.True(progress.Values.Count >= 2);
        for (var i = 1; i < progress.Values.Count; i++) Assert.True(progress.Values[i] > progress.Values[i - 1]);
        Assert.False(File.Exists(Path.Combine(_folder, "abc-1.mp4.parcial")));
        Assert.Equal(new[] { "abc-1.mp4" }, Store().List());
        Assert.True(Store().Exists("abc-1.mp4"));
    }

    [Fact]
    public async Task copy_refuses_when_free_space_is_below_size_plus_1_GB()
    {
        var source = Source(10 * 1024 * 1024);
        // Falta 1 MB e um pouco para chegar a 10 MB + 1 GB.
        var store = Store(freeBytes: OneGb + 9 * 1024 * 1024 - 5);

        var error = await Assert.ThrowsAsync<MediaStoreException>(
            () => store.CopyAsync(source, "a.mp4", new SyncProgress(), CancellationToken.None));

        Assert.Contains("Sem espaço no disco", error.Message);
        Assert.Equal("Sem espaço no disco: faltam 2 MB.", error.Message);
        Assert.Empty(Store().List());
        Assert.False(Directory.Exists(_folder) && Directory.EnumerateFiles(_folder).Any());
    }

    [Fact]
    public async Task copy_leaves_no_partial_file_on_cancel()
    {
        var source = Source(5 * 1024 * 1024);
        using var cts = new CancellationTokenSource();
        var progress = new SyncProgress { OnReport = _ => cts.Cancel() };

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => Store().CopyAsync(source, "a.mp4", progress, cts.Token));

        Assert.Empty(Directory.EnumerateFiles(_folder));
    }

    [Theory]
    [InlineData("..\\x.mp4")]
    [InlineData("a.exe")]
    [InlineData("../x.mp4")]
    [InlineData("x.mp4.parcial")]
    [InlineData("")]
    public async Task rejects_unsafe_file_names(string name)
    {
        var source = Source(10);
        await Assert.ThrowsAsync<ArgumentException>(
            () => Store().CopyAsync(source, name, new SyncProgress(), CancellationToken.None));
        Assert.Throws<ArgumentException>(() => Store().Exists(name));
        Assert.False(MediaStore.IsValidName(name));
    }

    [Fact]
    public void cleanup_deletes_unreferenced_files_older_than_grace_and_keeps_referenced_or_recent_ones()
    {
        var grace = TimeSpan.FromMinutes(2);
        Put("velho.mp4", TimeSpan.FromHours(1));
        Put("usado.mov", TimeSpan.FromHours(1));
        Put("novo.webm", TimeSpan.FromSeconds(30));
        Put("leia-me.txt", TimeSpan.FromHours(1));

        var deleted = Store().Cleanup(new HashSet<string> { "usado.mov" }, grace);

        Assert.Equal(1, deleted);
        Assert.False(File.Exists(Path.Combine(_folder, "velho.mp4")));
        Assert.True(File.Exists(Path.Combine(_folder, "usado.mov")));
        Assert.True(File.Exists(Path.Combine(_folder, "novo.webm")));
        // Arquivo que não é do GoStage: nunca apagado.
        Assert.True(File.Exists(Path.Combine(_folder, "leia-me.txt")));
        Assert.Equal(new[] { "novo.webm", "usado.mov" }, Store().List().OrderBy(n => n, StringComparer.Ordinal));
    }

    [Fact]
    public void cleanup_deletes_stale_partial_files()
    {
        var grace = TimeSpan.FromMinutes(2);
        Put("parado.mp4.parcial", TimeSpan.FromHours(1));
        Put("copiando.mp4.parcial", TimeSpan.FromSeconds(5));

        var deleted = Store().Cleanup(new HashSet<string> { "parado.mp4" }, grace);

        Assert.Equal(1, deleted);
        Assert.False(File.Exists(Path.Combine(_folder, "parado.mp4.parcial")));
        Assert.True(File.Exists(Path.Combine(_folder, "copiando.mp4.parcial")));
        Assert.Empty(Store().List());
    }

    [Fact]
    public void cleanup_and_list_without_folder_do_nothing()
    {
        Assert.Empty(Store().List());
        Assert.Equal(0, Store().Cleanup(new HashSet<string>(), TimeSpan.Zero));
        Assert.False(Store().Exists("a.mp4"));
    }
}
