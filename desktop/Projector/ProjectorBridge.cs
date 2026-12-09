using System.Text.Json;

namespace GoStage.Desktop.Projector;

/// <summary>A janela do telão e os monitores, vistos pela ponte. Tudo na thread da janela principal.</summary>
internal interface IProjectorHost
{
    IReadOnlyList<ScreenInfo> Screens();

    /// <summary>Manda JSON para a página principal.</summary>
    void Post(string json);

    /// <summary>Fecha a janela do telão, se estiver aberta.</summary>
    void CloseWindow();

    bool WindowOpen { get; }
}

/// <summary>
/// Monitores do telão (src/projector/screenBridge.ts). A página diz "hello" e o monitor escolhido
/// ("target", antes do <c>window.open</c>); o app manda a lista de monitores e avisa quando o monitor do
/// telão some ("lost", com a janela já fechada) ou volta ("back"). O prefixo é interno: não muda.
/// </summary>
internal sealed class ProjectorBridge
{
    public const string HelloType = "stagecue:projector:hello";
    public const string TargetType = "stagecue:projector:target";

    private const int MaxIdLength = 200;

    private readonly IProjectorHost _host;
    private readonly ScreenWatch _watch = new(null);

    public ProjectorBridge(IProjectorHost host) => _host = host;

    /// <summary>Mensagem desta ponte?</summary>
    public static bool Handles(string type) => type is HelloType or TargetType;

    /// <summary>Monitor escolhido pela página (<c>Screen.DeviceName</c>), ou <c>null</c>.</summary>
    public string? TargetId => _watch.TargetId;

    /// <summary>Mensagem da página (origem já conferida), na thread da janela.</summary>
    public void HandlePageMessage(string type, JsonElement root)
    {
        switch (type)
        {
            case HelloType:
                PostScreens(_host.Screens());
                break;
            case TargetType:
                var id = root.TryGetProperty("id", out var value) && value.ValueKind == JsonValueKind.String
                    ? value.GetString()
                    : null;
                _watch.TargetId = id is { Length: > 0 and <= MaxIdLength } ? id : null;
                break;
        }
    }

    /// <summary>Monitores mudaram (SystemEvents.DisplaySettingsChanged), na thread da janela.</summary>
    public void DisplayChanged()
    {
        var screens = _host.Screens();
        var change = _watch.Update(screens, _host.WindowOpen);
        PostScreens(screens);
        switch (change)
        {
            case ScreenEvent.Lost lost:
                // O aviso sai antes de fechar: a página sabe que foi o app (não o operador) que fechou.
                Post(new { type = "stagecue:projector:lost", name = lost.Name });
                _host.CloseWindow();
                break;
            case ScreenEvent.Back back:
                Post(new { type = "stagecue:projector:back", name = back.Name });
                break;
        }
    }

    /// <summary>A página vai ser trocada: o telão dela fecha (a nova o reabre).</summary>
    public void PageReloading() => _host.CloseWindow();

    private void PostScreens(IReadOnlyList<ScreenInfo> screens) =>
        Post(new
        {
            type = "stagecue:projector:screens",
            screens = screens.Select(s => new { id = s.Id, name = s.Name, width = s.Width, height = s.Height, hasApp = s.HasApp }),
            // Windows em "Duplicar" ou sem projetor (a janela Telão sugere Win+P).
            onlyOne = screens.Count == 1,
        });

    private void Post(object message) => _host.Post(JsonSerializer.Serialize(message));
}
