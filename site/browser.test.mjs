import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium, webkit } from 'playwright'
import { createSiteServer } from './serve.mjs'

const engine = process.env.SITE_BROWSER === 'webkit' ? webkit : chromium
test(
  'the article runs the Koota and tree examples under a repository URL',
  { timeout: 60_000 },
  async (t) => {
    const server = createSiteServer().listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    const root = 'http://127.0.0.1:' + server.address().port
    const browser = await engine.launch({
      executablePath: engine === chromium ? process.env.BROWSER_PATH || undefined : undefined,
    })
    t.after(() => browser.close())
    const base = 'https://pages.test/stream/'
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: 'reduce' })
      page.setDefaultTimeout(6_000)
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      // Serve only the output folder. Absolute paths and third-party requests fail.
      await page.route('**/*', async (route) => {
        const url = route.request().url()
        if (!url.startsWith(base)) {
          errors.push(url)
          return route.abort()
        }
        const response = await fetch(root + '/' + url.slice(base.length))
        if (!response.ok) errors.push(url)
        await route.fulfill({
          status: response.status,
          contentType: response.headers.get('content-type'),
          body: Buffer.from(await response.arrayBuffer()),
        })
      })
      await page.goto(base)
      const click = (id) => page.locator('#' + id).click()
      const text = (id) => page.locator('#' + id).textContent()
      async function count(n) {
        await page.waitForFunction((n) => document.getElementById('query').textContent === String(n), n)
        assert.equal(await page.locator('#particles .lit').count(), n)
      }
      async function phase(value, edition) {
        await page.locator('#delivery[data-phase="' + value + '"]').waitFor()
        assert.equal(await text('edition'), edition)
      }
      const noOverflow = async () => {
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          'layout overflow at ' + width,
        )
      }
      await count(0)
      await noOverflow()
      await click('add')
      await count(12)
      await click('add')
      assert.equal(await text('numEmit'), '2 emitters')
      await click('spawn')
      await count(13)
      await click('remove')
      await count(13)
      await click('remove')
      await count(0)
      assert.equal(await text('numParticles'), '13')
      await click('clear')
      assert.equal(await text('numParticles'), '12')

      const unstyled = await page
        .locator('pre code[data-lang=ts]')
        .evaluateAll((blocks) =>
          blocks
            .filter((block) => !block.querySelector('span[class^=tok-]'))
            .map((block) => block.textContent),
        )
      assert.deepEqual(unstyled, [])
      assert.ok((await page.locator('#activeCode .tok-function').count()) >= 6)
      assert.ok((await page.locator('#policyCode .tok-type').count()) >= 2)

      const labPhase = async (phase) => page.locator('#commit[data-phase="' + phase + '"]').waitFor()
      await labPhase('idle')
      await click('stepLab')
      await labPhase('reading')
      await click('commitLab')
      assert.equal(await text('lastCommit'), '[]')
      await click('stepLab')
      await labPhase('ready')
      assert.equal(await text('labBytes'), '[30,210]')
      assert.equal(await text('labCount'), '0')
      await click('commitLab')
      await labPhase('active')
      assert.equal(await text('labCount'), '12')
      await page.getByRole('button', { name: 'Particle 12', exact: true }).click()
      assert.match(await text('sampleValue'), /hue 210.0°/)
      await click('spawnLab')
      assert.equal(await text('labCount'), '13')
      await click('stepLab')
      await labPhase('withdrawing')
      assert.equal(await text('labCount'), '13')
      await click('commitLab')
      await labPhase('idle')
      assert.equal(await text('labCount'), '0')
      await click('stepLab')
      await click('resetLab')
      await labPhase('idle')
      assert.equal(await text('calls'), '0 reads')

      await click('stage')
      await click('labels')
      await click('rules')
      assert.equal(await text('batchLabels'), 'v2')
      assert.equal(await text('batchRules'), 'v1')
      assert.match(await text('batchNote'), /false/)
      await click('finish')
      assert.equal(await text('batchRules'), 'v1')
      await click('rules')
      assert.equal(await text('batchRules'), 'v2')
      assert.equal(await text('batchReads'), '2 reads')
      await click('batchReset')
      await page.locator('#stage:enabled').waitFor()
      assert.equal(await text('batchReads'), '1 read')

      const art = () => page.locator('#poster').innerHTML()
      const original = await art()
      await click('advance')
      await phase('waiting', 'A')
      assert.equal(await page.locator('.node[data-state=held]').count(), 1)
      await noOverflow()
      await click('fault')
      await phase('failed', 'A')
      assert.equal(await art(), original)
      await click('attempt')
      assert.match(await text('message'), /returned false/)
      assert.equal(await art(), original)
      await click('inspect')
      const snapshot = JSON.parse(await text('snapshot'))
      assert.deepEqual(
        snapshot.blocked.map((item) => item.id),
        ['pattern', 'print'],
      )
      assert.equal(snapshot.failures[0].code, 'integrity')
      await click('close')
      await click('advance')
      await phase('ready', 'A')
      assert.equal(await art(), original)
      await click('advance')
      await phase('live', 'B')
      assert.notEqual(await art(), original)
      await click('fault')
      await phase('ready', 'B')
      assert.equal(await page.locator('[data-id=pattern] span').textContent(), 'cached')
      await page.locator('[data-id=palette]').click()
      assert.match(await text('nodeInfo'), /\d+ B · [a-f0-9]{8}/)
      await click('restart')
      await phase('live', 'A')
      await click('advance')
      await click('replace')
      await phase('ready', 'A')
      await click('advance')
      await phase('live', 'C')
      await click('edit')
      assert.equal(await text('edits'), '1 edit')
      const versions = () => page.locator('#byteChart code').allTextContents()
      const revision = async () => (await page.locator('.printRoot').textContent()).split(' · ')[1]
      assert.ok(!(await versions()).includes(await revision()))
      await click('sync')
      assert.deepEqual(await versions(), [await revision(), await revision()])
      await click('pattern')
      assert.equal(await page.locator('.fileList>div').count(), 1)
      await click('sync')
      await click('pattern')
      assert.equal(await page.locator('.fileList>div').count(), 2)
      assert.equal(await page.locator('#byteChart small').filter({ hasText: ' 0 B files' }).count(), 2)
      await click('resetCopies')
      await noOverflow()
      if (width === 390) {
        await page.setViewportSize({ width: 320, height: 700 })
        await noOverflow()
        assert.deepEqual(
          await page
            .locator('pre:visible')
            .evaluateAll((nodes) =>
              nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.textContent),
            ),
          [],
        )
      }
      assert.equal(await page.locator('#error').isVisible(), false)
      assert.deepEqual(errors, [])
      await page.close()
    }
  },
)
