using System.Net.Sockets;

namespace GoStage.Desktop.Remote;

/// <summary>
/// Um celular conectado por WebSocket. Lê quadros até o celular fechar, mandar algo inválido ou ficar
/// 30 s calado (ele manda ping a cada 1 s). Os envios passam um por vez (<see cref="SemaphoreSlim"/>);
/// envio que falha ou demora fecha só esta conexão.
/// </summary>
internal sealed class RemoteConnection
{
    public static readonly TimeSpan IdleTimeout = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan SendTimeout = TimeSpan.FromSeconds(5);

    /// <summary>Cabe o maior quadro aceito (14 bytes de cabeçalho + 4096) e o resto do cabeçalho HTTP.</summary>
    private const int BufferSize = HttpRequest.MaxHeadBytes + 64;

    private readonly TcpClient _tcp;
    private readonly Stream _stream;
    private readonly CancellationTokenSource _cts;
    private readonly SemaphoreSlim _sendLock = new(1, 1);
    private int _closed;

    /// <summary>Aceite (101) já enviado: pode receber Broadcast. Lido e escrito com a trava do servidor.</summary>
    public bool Open { get; set; }

    public RemoteConnection(TcpClient tcp, Stream stream, CancellationToken serverToken)
    {
        _tcp = tcp;
        _stream = stream;
        _cts = CancellationTokenSource.CreateLinkedTokenSource(serverToken);
    }

    /// <summary>Envia um quadro já codificado. Nunca lança: falha fecha a conexão.</summary>
    public async Task SendAsync(byte[] frame)
    {
        if (Volatile.Read(ref _closed) != 0) return;
        try
        {
            await _sendLock.WaitAsync(_cts.Token).ConfigureAwait(false);
            try
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
                timeout.CancelAfter(SendTimeout);
                await _stream.WriteAsync(frame, timeout.Token).ConfigureAwait(false);
            }
            finally
            {
                _sendLock.Release();
            }
        }
        catch (Exception e) when (e is IOException or SocketException or OperationCanceledException or ObjectDisposedException)
        {
            Close();
        }
    }

    /// <summary>Manda o quadro de fechamento e encerra.</summary>
    public async Task DropAsync()
    {
        await SendAsync(WebSocketFrames.EncodeClose()).ConfigureAwait(false);
        Close();
    }

    /// <summary>Fecha o socket na hora (pode ser chamado várias vezes, de qualquer thread).</summary>
    public void Close()
    {
        if (Interlocked.Exchange(ref _closed, 1) != 0) return;
        try { _cts.Cancel(); } catch (ObjectDisposedException) { }
        _tcp.Dispose();
    }

    /// <summary>
    /// Laço de leitura. <paramref name="initial"/> são bytes que chegaram junto com o cabeçalho HTTP.
    /// Cada texto vai para <paramref name="onText"/>; ping é respondido aqui. Termina com a conexão fechada.
    /// </summary>
    public async Task RunAsync(ReadOnlyMemory<byte> initial, Action<RemoteConnection, string> onText)
    {
        var buf = new byte[BufferSize];
        initial.CopyTo(buf);
        int count = initial.Length;
        try
        {
            while (true)
            {
                while (true)
                {
                    var frame = WebSocketFrames.TryDecode(buf.AsSpan(0, count), out int used);
                    if (frame.Kind == FrameKind.Incomplete) break;
                    if (frame.Kind == FrameKind.Invalid)
                    {
                        await SendAsync(WebSocketFrames.EncodeClose()).ConfigureAwait(false);
                        return;
                    }
                    Buffer.BlockCopy(buf, used, buf, 0, count - used);
                    count -= used;
                    switch (frame.Kind)
                    {
                        case FrameKind.Text:
                            onText(this, frame.Text!);
                            break;
                        case FrameKind.Ping:
                            await SendAsync(WebSocketFrames.EncodePong(frame.Payload ?? Array.Empty<byte>())).ConfigureAwait(false);
                            break;
                        case FrameKind.Close:
                            await SendAsync(WebSocketFrames.EncodeClose()).ConfigureAwait(false);
                            return;
                    }
                }
                if (count == buf.Length) return; // não acontece: o maior quadro aceito cabe no buffer

                using var idle = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
                idle.CancelAfter(IdleTimeout);
                int n = await _stream.ReadAsync(buf.AsMemory(count), idle.Token).ConfigureAwait(false);
                if (n == 0) return;
                count += n;
            }
        }
        catch (Exception e) when (e is IOException or SocketException or OperationCanceledException or ObjectDisposedException)
        {
            // Celular caiu, calou por 30 s ou o servidor parou.
        }
        finally
        {
            Close();
            _cts.Dispose();
        }
    }
}
