namespace GoStage.Desktop.Projector;

/// <summary>
/// Um monitor ligado, como a página o vê (janela Telão). <c>Id</c> é o <c>Screen.DeviceName</c> do Windows
/// (ex.: <c>\\.\DISPLAY2</c>); <c>HasApp</c> marca o monitor onde está a janela do GoStage.
/// </summary>
internal sealed record ScreenInfo(string Id, string Name, int Width, int Height, bool HasApp)
{
    /// <summary>Os monitores de agora, com o do GoStage marcado.</summary>
    public static IReadOnlyList<ScreenInfo> Current(Screen appScreen) =>
        Screen.AllScreens
            .Select(s => new ScreenInfo(s.DeviceName, DisplayName(s.DeviceName), s.Bounds.Width, s.Bounds.Height,
                s.DeviceName == appScreen.DeviceName))
            .ToList();

    /// <summary>"Monitor 2" a partir de <c>\\.\DISPLAY2</c> (o número que o Windows mostra em Configurações › Vídeo).</summary>
    public static string DisplayName(string deviceName)
    {
        var digits = new string(deviceName.Reverse().TakeWhile(char.IsDigit).Reverse().ToArray());
        return digits.Length > 0 ? $"Monitor {digits}" : deviceName.TrimStart('\\', '.');
    }
}
