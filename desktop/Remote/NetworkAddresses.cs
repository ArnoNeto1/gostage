using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace GoStage.Desktop.Remote;

internal sealed record NicInfo(string Name, string Description, NetworkInterfaceType Type, OperationalStatus Status, IPAddress[] IPv4, bool HasGateway);

/// <summary>Escolhe os endereços da rede local que o celular pode usar para chegar ao app.</summary>
internal static class NetworkAddresses
{
    private static readonly string[] VirtualMarkers = { "Hyper-V", "VirtualBox", "VMware", "vEthernet", "WireGuard", "Tailscale", "ZeroTier" };

    /// <summary>
    /// Só interfaces ativas, sem loopback e sem APIPA (169.254.x.x). Primeiro as com gateway e não
    /// virtuais, depois as reais sem gateway; virtuais (VM, VPN) só entram se não houver nenhuma real.
    /// </summary>
    public static IReadOnlyList<IPAddress> Choose(IEnumerable<NicInfo> nics)
    {
        var real = new List<(IPAddress Ip, bool Gateway)>();
        var virt = new List<IPAddress>();
        foreach (var nic in nics)
        {
            if (nic.Status != OperationalStatus.Up || nic.Type == NetworkInterfaceType.Loopback) continue;
            bool isVirtual = IsVirtual(nic);
            foreach (var ip in nic.IPv4)
            {
                if (ip.AddressFamily != AddressFamily.InterNetwork || IPAddress.IsLoopback(ip) || IsApipa(ip)) continue;
                if (isVirtual) virt.Add(ip);
                else real.Add((ip, nic.HasGateway));
            }
        }
        if (real.Count == 0) return virt;
        return real.Where(r => r.Gateway).Concat(real.Where(r => !r.Gateway)).Select(r => r.Ip).ToList();
    }

    /// <summary>As interfaces de rede do computador agora.</summary>
    public static IEnumerable<NicInfo> Current()
    {
        var result = new List<NicInfo>();
        NetworkInterface[] all;
        try { all = NetworkInterface.GetAllNetworkInterfaces(); }
        catch (Exception) { return result; }
        foreach (var n in all)
        {
            try
            {
                var props = n.GetIPProperties();
                var v4 = props.UnicastAddresses
                    .Select(u => u.Address)
                    .Where(a => a.AddressFamily == AddressFamily.InterNetwork)
                    .ToArray();
                bool gateway = props.GatewayAddresses.Any(g =>
                    g.Address.AddressFamily == AddressFamily.InterNetwork && !g.Address.Equals(IPAddress.Any));
                result.Add(new NicInfo(n.Name, n.Description, n.NetworkInterfaceType, n.OperationalStatus, v4, gateway));
            }
            catch (Exception)
            {
                // Interface que falha ao ser lida é ignorada.
            }
        }
        return result;
    }

    private static bool IsApipa(IPAddress ip)
    {
        var b = ip.GetAddressBytes();
        return b[0] == 169 && b[1] == 254;
    }

    private static bool IsVirtual(NicInfo nic)
    {
        foreach (var m in VirtualMarkers)
            if (Has(nic, m, StringComparison.OrdinalIgnoreCase)) return true;
        // "TAP" e "VPN" só em maiúsculas: sem isso, "tap" apareceria em nomes comuns.
        return Has(nic, "TAP", StringComparison.Ordinal) || Has(nic, "VPN", StringComparison.Ordinal);
    }

    private static bool Has(NicInfo nic, string marker, StringComparison cmp) =>
        nic.Name.Contains(marker, cmp) || nic.Description.Contains(marker, cmp);
}
