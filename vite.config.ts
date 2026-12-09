/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

const VERSION_MARK = 'self.__GOSTAGE_VERSION'
const PRECACHE_MARK = 'self.__GOSTAGE_PRECACHE'

function listFiles(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    return entry.isDirectory() ? listFiles(full, base) : [relative(base, full).split(sep).join('/')]
  })
}

/**
 * App instalável: gera o dist/sw.js a partir de src/pwa/sw.js, com a lista de todos os arquivos
 * do build e uma versão (hash do conteúdo). Build diferente = versão nova, que só entra quando
 * o app é fechado e aberto de novo.
 */
function serviceWorker(): Plugin {
  let root = process.cwd()
  let outDir = 'dist'
  return {
    name: 'gostage-service-worker',
    apply: 'build',
    configResolved(config) {
      root = config.root
      outDir = join(config.root, config.build.outDir)
    },
    closeBundle() {
      const template = readFileSync(join(root, 'src/pwa/sw.js'), 'utf8')
      if (!template.includes(VERSION_MARK) || !template.includes(PRECACHE_MARK)) {
        throw new Error('src/pwa/sw.js perdeu as marcas de versão/lista de arquivos')
      }
      const files = listFiles(outDir)
        .filter((file) => file !== 'sw.js')
        .sort()
      // A versão cobre os arquivos do app e o próprio service worker.
      const hash = createHash('sha256').update(template)
      for (const file of files) hash.update(file).update(readFileSync(join(outDir, file)))
      const source = template
        .replace(VERSION_MARK, JSON.stringify(hash.digest('hex').slice(0, 12)))
        .replace(PRECACHE_MARK, JSON.stringify(files.map((file) => `./${file}`)))
      writeFileSync(join(outDir, 'sw.js'), source)
    },
  }
}

// https://vite.dev/config/
// Modo "desktop" (npm run build:desktop): interface do app de Windows (pasta desktop/). Lá os
// arquivos já são locais, então não há service worker.
export default defineConfig(({ mode }) => ({
  // Caminhos relativos: o build também funciona servido de qualquer pasta (uso offline).
  base: './',
  plugins: [react(), tailwindcss(), ...(mode === 'desktop' ? [] : [serviceWorker()])],
  build: {
    // O app de Windows serve a página do celular (remote.html), uma entrada separada e pequena que não leva
    // React nem o resto do app, e a do telão (projector.html), aberta pela página principal. O build web não as inclui.
    rollupOptions: {
      input:
        mode === 'desktop' ? { main: 'index.html', remote: 'remote.html', projector: 'projector.html' } : 'index.html',
    },
    // Um bundle só, de propósito: tudo carrega ao abrir o app e nada é buscado sob demanda no
    // meio do evento (um pedaço que falhasse em carregar derrubaria a interface).
    chunkSizeWarningLimit: 1024,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  preview: {
    // Endereço fixo: o app instalado e os eventos guardados ficam presos a este endereço.
    port: 4173,
    strictPort: true,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['./tests/setup.ts'],
  },
}))
