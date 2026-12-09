using System.Security.Cryptography;
using System.Text;

namespace GoStage.Desktop;

internal static class Program
{
    // Nomes internos da janela única: os mesmos de quando o app se chamava StageCue, para a 0.5.0 e uma
    // versão anterior ainda aberta nunca rodarem juntas. Não mudam com o nome do app.
    private const string InstanceName = @"Local\StageCue.Desktop";
    private const string ActivateName = @"Local\StageCue.Desktop.Activate";

    /// <summary>Só para testes: outra pasta de dados, para nunca tocar nos eventos reais desta máquina.</summary>
    private const string DataDirVariable = "STAGECUE_DATA_DIR";

    [STAThread]
    private static void Main()
    {
        // Uma janela só: dois GoStage abertos seriam dois motores de áudio no mesmo evento. Com outra
        // pasta de dados (teste), a "janela única" é a daquela pasta.
        var suffix = TestDataFolder() is { } test ? "." + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(test.ToUpperInvariant())))[..16] : "";
        using var instance = new Mutex(initiallyOwned: true, InstanceName + suffix, out var first);
        if (!first)
        {
            try
            {
                using var wakeUp = EventWaitHandle.OpenExisting(ActivateName + suffix);
                wakeUp.Set();
            }
            catch (WaitHandleCannotBeOpenedException)
            {
                // A primeira janela ainda está abrindo: nada a trazer para a frente.
            }
            return;
        }

        using var activate = new EventWaitHandle(false, EventResetMode.AutoReset, ActivateName + suffix);
        ApplicationConfiguration.Initialize();
        var form = new MainForm();
        var listener = new Thread(() => WaitForSecondLaunch(activate, form)) { IsBackground = true, Name = "GoStage: segunda abertura" };
        listener.Start();
        Application.Run(form);
    }

    /// <summary>
    /// Pasta do WebView2 (eventos e áudios guardados): %LOCALAPPDATA%\StageCue\WebView2. Interna: continua
    /// com o nome de antes do GoStage, senão quem atualizasse abriria o app sem os eventos.
    /// </summary>
    public static string DataFolder() =>
        TestDataFolder() ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StageCue", "WebView2");

    /// <summary>
    /// Configuração do controle pelo celular: %LOCALAPPDATA%\StageCue\remote.json (no teste, dentro da
    /// pasta de teste).
    /// </summary>
    public static string RemoteSettingsPath() =>
        TestDataFolder() is { } test
            ? Path.Combine(test, "remote.json")
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StageCue", "remote.json");

    /// <summary>
    /// Pasta dos vídeos do telão: %LOCALAPPDATA%\StageCue\midia (no teste, dentro da pasta de teste).
    /// Fora da pasta do WebView2 e da cópia de segurança (.zip). Criada se ainda não existir.
    /// </summary>
    public static string MediaFolder()
    {
        var folder = TestDataFolder() is { } test
            ? Path.Combine(test, "midia")
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StageCue", "midia");
        Directory.CreateDirectory(folder);
        return folder;
    }

    /// <summary>
    /// Pasta de teste em STAGECUE_DATA_DIR (caminho completo), ou <c>null</c>. Caminho inválido impede a
    /// abertura (exceção): um teste nunca cai na pasta real por engano.
    /// </summary>
    private static string? TestDataFolder()
    {
        var value = Environment.GetEnvironmentVariable(DataDirVariable);
        return string.IsNullOrWhiteSpace(value) ? null : Path.GetFullPath(value);
    }

    /// <summary>Alguém abriu o GoStage de novo: traz a janela que já está aberta para a frente.</summary>
    private static void WaitForSecondLaunch(EventWaitHandle activate, MainForm form)
    {
        try
        {
            while (activate.WaitOne())
            {
                if (form.IsDisposed) return;
                try
                {
                    form.BeginInvoke(new Action(form.BringToFrontFromSecondLaunch));
                }
                catch (InvalidOperationException)
                {
                    // Janela ainda sem handle (abrindo): ignora este pedido.
                }
            }
        }
        catch (ObjectDisposedException)
        {
            // O app está fechando.
        }
    }
}
