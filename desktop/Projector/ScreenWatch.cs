namespace GoStage.Desktop.Projector;

/// <summary>O que mudou no monitor do telão depois de uma troca de monitores.</summary>
internal abstract record ScreenEvent
{
    public static readonly ScreenEvent None = new Nothing();

    /// <summary>Nada a fazer.</summary>
    public sealed record Nothing : ScreenEvent;

    /// <summary>O monitor do telão sumiu com o telão aberto: fechar e avisar.</summary>
    public sealed record Lost(string Name) : ScreenEvent;

    /// <summary>O monitor que tinha sumido voltou: a página reabre o telão (se estava aberto).</summary>
    public sealed record Back(string Name) : ScreenEvent;
}

/// <summary>
/// Vigia o monitor escolhido para o telão (sem Windows: recebe a lista de monitores e diz o que mudou).
/// "Volta" só depois de um "sumiu".
/// </summary>
internal sealed class ScreenWatch
{
    private string? _targetId;
    private string? _targetName;
    private bool _lost;

    public ScreenWatch(string? targetId) => _targetId = targetId;

    /// <summary>Monitor escolhido (<c>Screen.DeviceName</c>), ou <c>null</c>.</summary>
    public string? TargetId
    {
        get => _targetId;
        set
        {
            if (value == _targetId) return;
            _targetId = value;
            _targetName = null;
            _lost = false;
        }
    }

    /// <summary>Só um monitor ligado (Windows em "Duplicar" ou sem projetor).</summary>
    public bool OnlyOne { get; private set; }

    public ScreenEvent Update(IReadOnlyList<ScreenInfo> screens, bool windowOpen)
    {
        OnlyOne = screens.Count == 1;
        if (_targetId is null) return ScreenEvent.None;
        var target = screens.FirstOrDefault(s => s.Id == _targetId);
        if (target is not null)
        {
            _targetName = target.Name;
            if (!_lost) return ScreenEvent.None;
            _lost = false;
            return new ScreenEvent.Back(target.Name);
        }
        if (_lost || !windowOpen) return ScreenEvent.None;
        _lost = true;
        return new ScreenEvent.Lost(_targetName ?? ScreenInfo.DisplayName(_targetId));
    }
}
