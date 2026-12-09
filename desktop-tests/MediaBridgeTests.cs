using System.Text.Json;
using GoStage.Desktop.Projector;
using Xunit;

namespace GoStage.Desktop.Tests;

public sealed class MediaBridgeTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "gostage-ponte-midia-" + Guid.NewGuid().ToString("N"));
    private readonly string _folder;

    public MediaBridgeTests()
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

    /// <summary>Página falsa: roda na hora (sem thread de janela) e guarda o que recebeu.</summary>
    private sealed class FakePage : IProjectorPage
    {
        public readonly List<string> Posts = new();

        public void Invoke(Action action)
        {
            lock (Posts) action();
        }

        public void Post(string json) => Posts.Add(json);

        public List<JsonElement> Of(string type)
        {
            lock (Posts)
            {
                return Posts.Select(p => JsonDocument.Parse(p).RootElement)
                    .Where(p => p.GetProperty("type").GetString() == type).ToList();
            }
        }
    }

    private (MediaBridge Bridge, FakePage Page) Make()
    {
        var page = new FakePage();
        var store = new MediaStore(_folder, _ => long.MaxValue / 2, () => DateTime.UtcNow);
        return (new MediaBridge(store, page), page);
    }

    private static JsonElement Json(string text) => JsonDocument.Parse(text).RootElement;

    [Fact]
    public async Task import_copies_and_posts_progress_then_done()
    {
        var (bridge, page) = Make();
        var source = Path.Combine(_root, "video.mp4");
        File.WriteAllBytes(source, new byte[2 * 1024 * 1024 + 7]);

        await bridge.Handle("stagecue:projector:import",
            Json("""{"type":"stagecue:projector:import","id":"i1","fileName":"v-1.mp4"}"""), source);

        var done = Assert.Single(page.Of("stagecue:projector:import-done"));
        Assert.Equal("i1", done.GetProperty("id").GetString());
        Assert.Equal("v-1.mp4", done.GetProperty("fileName").GetString());
        Assert.Equal(2 * 1024 * 1024 + 7, done.GetProperty("size").GetInt64());
        Assert.NotEmpty(page.Of("stagecue:projector:import-progress"));
        Assert.True(File.Exists(Path.Combine(_folder, "v-1.mp4")));
    }

    [Fact]
    public async Task import_without_file_or_with_bad_name_posts_error()
    {
        var (bridge, page) = Make();
        var source = Path.Combine(_root, "video.mp4");
        File.WriteAllBytes(source, new byte[10]);

        await bridge.Handle("stagecue:projector:import",
            Json("""{"type":"stagecue:projector:import","id":"a","fileName":"v.mp4"}"""), null);
        await bridge.Handle("stagecue:projector:import",
            Json("""{"type":"stagecue:projector:import","id":"b","fileName":"..\\v.mp4"}"""), source);

        var errors = page.Of("stagecue:projector:import-error");
        Assert.Equal(new[] { "a", "b" }, errors.Select(e => e.GetProperty("id").GetString()));
        Assert.All(errors, e => Assert.False(string.IsNullOrWhiteSpace(e.GetProperty("message").GetString())));
        Assert.Empty(page.Of("stagecue:projector:import-done"));
    }

    [Fact]
    public async Task media_list_posts_the_files()
    {
        var (bridge, page) = Make();
        Directory.CreateDirectory(_folder);
        File.WriteAllBytes(Path.Combine(_folder, "a.mp4"), new byte[1]);

        await bridge.Handle("stagecue:projector:media-list", Json("""{"type":"stagecue:projector:media-list"}"""), null);

        var media = Assert.Single(page.Of("stagecue:projector:media"));
        Assert.Equal(new[] { "a.mp4" }, media.GetProperty("files").EnumerateArray().Select(f => f.GetString()));
    }

    [Fact]
    public async Task cleanup_without_keep_list_deletes_nothing()
    {
        var (bridge, _) = Make();
        Directory.CreateDirectory(_folder);
        var old = Path.Combine(_folder, "a.mp4");
        File.WriteAllBytes(old, new byte[1]);
        File.SetLastWriteTimeUtc(old, DateTime.UtcNow.AddHours(-1));

        await bridge.Handle("stagecue:projector:cleanup", Json("""{"type":"stagecue:projector:cleanup"}"""), null);
        Assert.True(File.Exists(old));

        await bridge.Handle("stagecue:projector:cleanup", Json("""{"type":"stagecue:projector:cleanup","keep":[]}"""), null);
        Assert.False(File.Exists(old));
    }
}
