using System.Security.Cryptography;
using System.Text;

namespace GoStage.Desktop.Remote;

internal enum FrameKind { Incomplete, Text, Close, Ping, Pong, Invalid }

internal readonly record struct FrameResult(FrameKind Kind, string? Text = null, byte[]? Payload = null);

/// <summary>
/// WebSocket (RFC 6455) no mínimo que o controle remoto precisa: handshake, quadros de texto, ping/pong
/// e fechamento. Cliente para servidor sempre mascarado; servidor para cliente nunca. Sem fragmentação,
/// sem binário e sem payload acima de <see cref="MaxPayload"/>.
/// </summary>
internal static class WebSocketFrames
{
    public const int MaxPayload = 4096;
    private const string HandshakeGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

    public static string AcceptKey(string clientKey)
    {
        var hash = SHA1.HashData(Encoding.ASCII.GetBytes(clientKey + HandshakeGuid));
        return Convert.ToBase64String(hash);
    }

    public static byte[] EncodeText(string text) => Encode(0x1, Encoding.UTF8.GetBytes(text));

    public static byte[] EncodeClose() => Encode(0x8, ReadOnlySpan<byte>.Empty);

    public static byte[] EncodePong(ReadOnlySpan<byte> payload) => Encode(0xA, payload);

    private static byte[] Encode(int opcode, ReadOnlySpan<byte> payload)
    {
        int len = payload.Length;
        int header = len < 126 ? 2 : len <= 0xFFFF ? 4 : 10;
        var buf = new byte[header + len];
        buf[0] = (byte)(0x80 | opcode);
        if (len < 126) buf[1] = (byte)len;
        else if (len <= 0xFFFF)
        {
            buf[1] = 126;
            buf[2] = (byte)(len >> 8);
            buf[3] = (byte)len;
        }
        else
        {
            buf[1] = 127;
            for (int i = 0; i < 8; i++) buf[2 + i] = (byte)((long)len >> (8 * (7 - i)));
        }
        payload.CopyTo(buf.AsSpan(header));
        return buf;
    }

    /// <summary>
    /// Tenta ler um quadro do começo do buffer. <paramref name="consumed"/> é o tamanho do quadro quando
    /// o resultado não é Incomplete nem Invalid; Invalid pede para encerrar a conexão.
    /// </summary>
    public static FrameResult TryDecode(ReadOnlySpan<byte> buffer, out int consumed)
    {
        consumed = 0;
        if (buffer.Length < 2) return new FrameResult(FrameKind.Incomplete);

        byte b0 = buffer[0], b1 = buffer[1];
        bool fin = (b0 & 0x80) != 0;
        int rsv = b0 & 0x70;
        int opcode = b0 & 0x0F;
        bool masked = (b1 & 0x80) != 0;
        int len7 = b1 & 0x7F;

        if (!fin || rsv != 0 || !masked) return new FrameResult(FrameKind.Invalid);
        if (opcode != 0x1 && opcode != 0x8 && opcode != 0x9 && opcode != 0xA) return new FrameResult(FrameKind.Invalid);

        int pos = 2;
        int len;
        if (len7 < 126) len = len7;
        else if (len7 == 126)
        {
            if (buffer.Length < 4) return new FrameResult(FrameKind.Incomplete);
            len = (buffer[2] << 8) | buffer[3];
            pos = 4;
        }
        else return new FrameResult(FrameKind.Invalid); // 64 bits: sempre maior que o limite

        if (len > MaxPayload) return new FrameResult(FrameKind.Invalid);
        if (opcode >= 0x8 && len > 125) return new FrameResult(FrameKind.Invalid); // controle: até 125 bytes

        int total = pos + 4 + len;
        if (buffer.Length < total) return new FrameResult(FrameKind.Incomplete);

        var mask = buffer.Slice(pos, 4);
        var data = buffer.Slice(pos + 4, len);
        var payload = new byte[len];
        for (int i = 0; i < payload.Length; i++) payload[i] = (byte)(data[i] ^ mask[i & 3]);

        switch (opcode)
        {
            case 0x1:
                try
                {
                    var text = new UTF8Encoding(false, true).GetString(payload);
                    consumed = total;
                    return new FrameResult(FrameKind.Text, text, payload);
                }
                catch (ArgumentException)
                {
                    return new FrameResult(FrameKind.Invalid);
                }
            case 0x8:
                consumed = total;
                return new FrameResult(FrameKind.Close, null, payload);
            case 0x9:
                consumed = total;
                return new FrameResult(FrameKind.Ping, null, payload);
            default:
                consumed = total;
                return new FrameResult(FrameKind.Pong, null, payload);
        }
    }
}
