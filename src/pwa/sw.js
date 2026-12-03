// Service worker do StageCue: guarda o app no computador para ele abrir sem internet (app
// instalado). O build (plugin em vite.config.ts) troca as duas marcas self.__STAGECUE_* abaixo
// pela versão e pela lista de arquivos do build.
//
// Regras para o show:
// - na instalação guarda TODOS os arquivos do app de uma vez (se um falhar, nada é trocado e
//   o navegador tenta de novo depois);
// - responde do que está guardado, sem depender da rede;
// - versão nova nunca assume com o app aberto: fica esperando até todas as janelas do StageCue
//   serem fechadas (sem skipWaiting e sem recarregar a página sozinha).

const VERSION = self.__STAGECUE_VERSION
const PRECACHE = self.__STAGECUE_PRECACHE
const CACHE = `stagecue-${VERSION}`
const INDEX = new URL('./index.html', self.location.href).href

self.addEventListener('install', (event) => {
  // cache: 'reload' pula o cache HTTP: nada de guardar um index.html velho na versão nova.
  const requests = PRECACHE.map((url) => new Request(url, { cache: 'reload' }))
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(requests)))
})

self.addEventListener('activate', (event) => {
  // Só acontece quando nenhuma janela usa mais a versão anterior: aí ela pode sair do disco.
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('stagecue-') && key !== CACHE).map((key) => caches.delete(key)))),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return
  // Abrir o app (qualquer endereço dentro dele) responde com o index.html guardado.
  const navigate = request.mode === 'navigate'
  // ignoreVary: os arquivos são estáticos e do próprio app. Sem isso, um "Vary: Origin" ou
  // "Vary: Accept-Encoding" do servidor faria o script do app não ser achado offline.
  event.respondWith(
    caches
      .open(CACHE)
      .then((cache) => cache.match(navigate ? INDEX : request, { ignoreSearch: navigate, ignoreVary: true }))
      .then((cached) => cached ?? fetch(request)),
  )
})
