using System.Text.Json;
using GoStage.Desktop.Projector;
using Xunit;

namespace GoStage.Desktop.Tests;

public sealed class ScreenWatchTests
{
    private static readonly ScreenInfo Notebook = new(@"\\.\DISPLAY1", "Monitor 1", 1920, 1080, true);
    private static readonly ScreenInfo Projetor = new(@"\\.\DISPLAY2", "Monitor 2", 1280, 720, false);

    [Fact]
    public void LostScreenClosesAndReports()
    {
        var watch = new ScreenWatch(Projetor.Id);
        Assert.Equal(ScreenEvent.None, watch.Update(new[] { Notebook, Projetor }, windowOpen: true));

        var lost = watch.Update(new[] { Notebook }, windowOpen: true);

        Assert.Equal(new ScreenEvent.Lost("Monitor 2"), lost);
    }

    [Fact]
    public void ReturningScreenReopens()
    {
        var watch = new ScreenWatch(Projetor.Id);
        // Sem ter sumido antes, o monitor presente não é "volta".
        Assert.Equal(ScreenEvent.None, watch.Update(new[] { Notebook, Projetor }, windowOpen: false));
        watch.Update(new[] { Notebook, Projetor }, windowOpen: true);
        watch.Update(new[] { Notebook }, windowOpen: true);
        // Enquanto continua fora (janela já fechada), nada novo.
        Assert.Equal(ScreenEvent.None, watch.Update(new[] { Notebook }, windowOpen: false));

        var back = watch.Update(new[] { Notebook, Projetor }, windowOpen: false);

        Assert.Equal(new ScreenEvent.Back("Monitor 2"), back);
        // Uma volta só.
        Assert.Equal(ScreenEvent.None, watch.Update(new[] { Notebook, Projetor }, windowOpen: false));
    }

    [Fact]
    public void SingleScreenReportsDuplicateHint()
    {
        var watch = new ScreenWatch(null);
        watch.Update(new[] { Notebook }, windowOpen: false);
        Assert.True(watch.OnlyOne);
        watch.Update(new[] { Notebook, Projetor }, windowOpen: false);
        Assert.False(watch.OnlyOne);
    }

    [Fact]
    public void NoEventWhenTargetUnchanged()
    {
        var watch = new ScreenWatch(Projetor.Id);
        var other = new ScreenInfo(@"\\.\DISPLAY3", "Monitor 3", 800, 600, false);
        Assert.Equal(ScreenEvent.None, watch.Update(new[] { Notebook, Projetor }, windowOpen: true));
        Assert.Equal(ScreenEvent.None, watch.Update(new[] { Notebook, Projetor, other }, windowOpen: true));
        Assert.Equal(ScreenEvent.None, watch.Update(new[] { Notebook, Projetor }, windowOpen: true));
        // Sem monitor escolhido, nada a vigiar.
        var none = new ScreenWatch(null);
        Assert.Equal(ScreenEvent.None, none.Update(new[] { Notebook }, windowOpen: true));
    }

    [Fact]
    public void LostWithWindowClosedIsSilent()
    {
        var watch = new ScreenWatch(Projetor.Id);
        Assert.Equal(ScreenEvent.None, watch.Update(new[] { Notebook }, windowOpen: false));
        Assert.Equal(ScreenEvent.None, watch.Update(new[] { Notebook, Projetor }, windowOpen: false));
    }

    /// <summary>Janela e monitores falsos para a ponte.</summary>
    private sealed class FakeHost : IProjectorHost
    {
        public readonly List<string> Posts = new();
        public List<ScreenInfo> List = new() { Notebook, Projetor };
        public bool Open;
        public int Closes;
        public IReadOnlyList<ScreenInfo> Screens() => List;
        public void Post(string json) => Posts.Add(json);
        public void CloseWindow()
        {
            Closes++;
            Open = false;
        }
        public bool WindowOpen => Open;
    }

    private static JsonElement Parse(string json) => JsonDocument.Parse(json).RootElement;

    private static void FromPage(ProjectorBridge bridge, string json)
    {
        var root = Parse(json);
        bridge.HandlePageMessage(root.GetProperty("type").GetString()!, root);
    }

    [Fact]
    public void HelloSendsScreensInCamelCase()
    {
        var host = new FakeHost();
        var bridge = new ProjectorBridge(host);

        FromPage(bridge, """{"type":"stagecue:projector:hello"}""");

        var m = Parse(Assert.Single(host.Posts));
        Assert.Equal("stagecue:projector:screens", m.GetProperty("type").GetString());
        Assert.False(m.GetProperty("onlyOne").GetBoolean());
        var first = m.GetProperty("screens")[0];
        Assert.Equal(@"\\.\DISPLAY1", first.GetProperty("id").GetString());
        Assert.Equal("Monitor 1", first.GetProperty("name").GetString());
        Assert.Equal(1920, first.GetProperty("width").GetInt32());
        Assert.Equal(1080, first.GetProperty("height").GetInt32());
        Assert.True(first.GetProperty("hasApp").GetBoolean());
    }

    [Fact]
    public void BridgeClosesWindowOnLostAndReportsBack()
    {
        var host = new FakeHost { Open = true };
        var bridge = new ProjectorBridge(host);
        FromPage(bridge, """{"type":"stagecue:projector:target","id":"\\\\.\\DISPLAY2"}""");
        Assert.Equal(@"\\.\DISPLAY2", bridge.TargetId);

        host.List = new() { Notebook };
        bridge.DisplayChanged();

        Assert.Equal(1, host.Closes);
        Assert.Contains(host.Posts, p => p.Contains("stagecue:projector:lost") && p.Contains("Monitor 2"));

        host.List = new() { Notebook, Projetor };
        bridge.DisplayChanged();
        Assert.Contains(host.Posts, p => p.Contains("stagecue:projector:back") && p.Contains("Monitor 2"));
        // Cada troca de monitores também manda a lista nova.
        Assert.Equal(2, host.Posts.Count(p => p.Contains("stagecue:projector:screens")));
    }

    [Fact]
    public void PageReloadingClosesWindow()
    {
        var host = new FakeHost { Open = true };
        var bridge = new ProjectorBridge(host);
        bridge.PageReloading();
        Assert.Equal(1, host.Closes);
        Assert.True(ProjectorBridge.Handles("stagecue:projector:hello"));
        Assert.True(ProjectorBridge.Handles("stagecue:projector:target"));
        Assert.False(ProjectorBridge.Handles("stagecue:projector:import"));
    }
}
