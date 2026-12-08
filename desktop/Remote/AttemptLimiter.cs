using System.Net;

namespace GoStage.Desktop.Remote;

/// <summary>
/// Freio de tentativas de token por endereço: 5 falhas seguidas bloqueiam o endereço por 30 s.
/// O relógio vem de fora para os testes.
/// </summary>
internal sealed class AttemptLimiter
{
    private const int MaxFailures = 5;
    private static readonly TimeSpan BlockTime = TimeSpan.FromSeconds(30);

    private readonly Func<DateTime> _clock;
    private readonly object _lock = new();
    private readonly Dictionary<IPAddress, (int Failures, DateTime BlockedUntil)> _state = new();

    public AttemptLimiter(Func<DateTime> clock) => _clock = clock;

    public bool IsBlocked(IPAddress ip)
    {
        lock (_lock)
        {
            return _state.TryGetValue(ip, out var s) && _clock() < s.BlockedUntil;
        }
    }

    public void Fail(IPAddress ip)
    {
        lock (_lock)
        {
            var now = _clock();
            _state.TryGetValue(ip, out var s);
            int failures = s.Failures + 1;
            if (failures >= MaxFailures)
                _state[ip] = (0, now + BlockTime);
            else
                _state[ip] = (failures, s.BlockedUntil);
        }
    }

    public void Succeed(IPAddress ip)
    {
        lock (_lock) { _state.Remove(ip); }
    }
}
