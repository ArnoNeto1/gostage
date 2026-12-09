namespace GoStage.Desktop.Projector;

/// <summary>
/// Abertura da janela do telão no <c>NewWindowRequested</c> (um <c>async void</c>): nenhuma exceção pode
/// escapar, senão o .NET mostra a caixa de "exceção sem tratamento" por cima do app no meio do evento.
/// Qualquer falha fecha a janela e vai para o log; a página vê a janela fechada.
/// </summary>
internal static class NewWindowGuard
{
    /// <returns>A janela aberta, ou <c>null</c> se a abertura falhou.</returns>
    public static async Task<T?> OpenAsync<T>(Func<Task<T>> open, Action close, Action<Exception> log) where T : class
    {
        try
        {
            return await open();
        }
        catch (Exception ex)
        {
            log(ex);
            try
            {
                close();
            }
            catch (Exception closeError)
            {
                log(closeError);
            }
            return null;
        }
    }
}
