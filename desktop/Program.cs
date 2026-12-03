namespace StageCue.Desktop;

internal static class Program
{
    private const string InstanceName = @"Local\StageCue.Desktop";
    private const string ActivateName = @"Local\StageCue.Desktop.Activate";

    [STAThread]
    private static void Main()
    {
        // Uma janela só: dois StageCue abertos seriam dois motores de áudio no mesmo evento.
        using var instance = new Mutex(initiallyOwned: true, InstanceName, out var first);
        if (!first)
        {
            try
            {
                using var wakeUp = EventWaitHandle.OpenExisting(ActivateName);
                wakeUp.Set();
            }
            catch (WaitHandleCannotBeOpenedException)
            {
                // A primeira janela ainda está abrindo: nada a trazer para a frente.
            }
            return;
        }

        using var activate = new EventWaitHandle(false, EventResetMode.AutoReset, ActivateName);
        ApplicationConfiguration.Initialize();
        var form = new MainForm();
        var listener = new Thread(() => WaitForSecondLaunch(activate, form)) { IsBackground = true, Name = "StageCue: segunda abertura" };
        listener.Start();
        Application.Run(form);
    }

    /// <summary>Alguém abriu o StageCue de novo: traz a janela que já está aberta para a frente.</summary>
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
