import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { fake } from './cases.mjs'

const api = fake()
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.mjs': 'text/javascript',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
}
const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url)))
const headers = config.headers.find(rule => rule.source === '/verify/(.*)').headers
const root = new URL('../public/verify/', import.meta.url)

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  try {
    if (req.method !== 'GET') return res.writeHead(405).end()
    if (req.url.startsWith('/v1/')) {
      const data = await api(req.url)
      res.setHeader('Content-Type', 'application/json')
      return res.end(JSON.stringify(data))
    }
    const path = req.url.split('?')[0]
    const file = path === '/verify/' ? 'index.html' : path.slice('/verify/'.length)
    const type = types[extname(file)]
    if (!path.startsWith('/verify/') || !type || !/^(?:(?:vendor|icons)\/)?[\w-]+\.[a-z]+$/.test(file)) {
      return res.writeHead(404).end()
    }
    const data = await readFile(new URL(file, root))
    for (const { key, value } of headers) res.setHeader(key, value)
    res.setHeader('Content-Type', type)
    res.end(data)
  } catch {
    res.writeHead(404).end()
  }
})
server.listen(5501, '127.0.0.1', () => {
  console.log('Synthetic fixture preview at http://localhost:5501/verify/')
})
