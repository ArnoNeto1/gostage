using System.Drawing;
using GoStage.Desktop.Projector;
using Xunit;

namespace GoStage.Desktop.Tests;

public sealed class ProjectorWindowTests
{
    [Fact]
    public void WindowedTelaoSitsInTheBottomRightCornerAndNeverOnTheAppCenter()
    {
        var area = new Rectangle(0, 0, 1920, 1040);

        var bounds = ProjectorWindow.WindowedBounds(area);

        // O quarto de baixo à direita da tela, com 16 px de margem em volta.
        Assert.Equal(new Rectangle(960 + 16, 520 + 16, 960 - 32, 520 - 32), bounds);
        Assert.False(bounds.Contains(area.X + area.Width / 2, area.Y + area.Height / 2));
        Assert.True(area.Contains(bounds));
    }

    [Fact]
    public void WindowedTelaoFollowsTheWorkingAreaOfASecondaryScreen()
    {
        // Monitor à esquerda do principal e barra de tarefas no topo (área de trabalho deslocada).
        var area = new Rectangle(-1280, 40, 1280, 680);

        var bounds = ProjectorWindow.WindowedBounds(area);

        Assert.Equal(new Rectangle(-640 + 16, 40 + 340 + 16, 640 - 32, 340 - 32), bounds);
        Assert.True(area.Contains(bounds));
    }
}

public sealed class NewWindowGuardTests
{
    [Fact]
    public async Task AnyFailureWhileOpeningIsSwallowedClosesTheWindowAndIsLogged()
    {
        var closed = 0;
        var logged = new List<Exception>();

        var result = await NewWindowGuard.OpenAsync<string>(
            () => throw new ArgumentException("qualquer"), () => closed++, logged.Add);

        Assert.Null(result);
        Assert.Equal(1, closed);
        Assert.IsType<ArgumentException>(Assert.Single(logged));
    }

    [Fact]
    public async Task AFailingCloseIsAlsoSwallowed()
    {
        var logged = new List<Exception>();

        var result = await NewWindowGuard.OpenAsync<string>(
            () => Task.FromException<string>(new InvalidOperationException("fechada")),
            () => throw new ObjectDisposedException("janela"), logged.Add);

        Assert.Null(result);
        Assert.Equal(2, logged.Count);
    }

    [Fact]
    public async Task SuccessReturnsTheNewWindow()
    {
        var closed = 0;

        var result = await NewWindowGuard.OpenAsync(() => Task.FromResult("core"), () => closed++, _ => { });

        Assert.Equal("core", result);
        Assert.Equal(0, closed);
    }
}
