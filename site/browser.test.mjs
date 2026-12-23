import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { merge } from '../spike/index.mjs'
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
      const ids = await page.locator('[id]').evaluateAll((nodes) => nodes.map((n) => n.id))
      assert.deepEqual(
        ids.filter((id, i) => ids.indexOf(id) !== i),
        [],
        'IDs must be unique',
      )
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

      const part = (name) => page.locator('[data-part="' + name + '"]')
      const glowKey = await part('GlowKey').textContent()
      const hue = page.locator('#endHue')
      await click('flipBit')
      assert.equal(await hue.inputValue(), '211')
      assert.equal(await part('GlowKey').textContent(), glowKey)
      assert.equal(await page.locator('[data-part].changed').count(), 5)
      assert.equal(await page.locator('#traceInput .deltaHash').count(), 1)
      await click('formatInput')
      assert.equal(hash('sha256', await text('traceInput')), await text('newHash'))
      await part('PaletteKey').click()
      assert.equal('Palette:' + hash('sha256', await text('traceInput')), await text('newHash'))
      await part('file').click()
      assert.equal(await text('traceInput'), '1e d3')
      await click('tryPalette')
      await page.locator('#glowStrip i').last().waitFor()
      assert.match(await text('stripNote'), /12 particles · 30° to 211°/)
      await part('plan').click()
      const download = page.waitForEvent('download')
      await click('saveSnapshot')
      const saved = await download
      const compiled = merge([new Uint8Array(await readFile(await saved.path()))])
      assert.equal(compiled.plan.revision, await text('newHash'))
      await saved.delete()
      await hue.press('Home')
      assert.equal(await text('fileHex'), '1e 00 · 2 bytes')
      await click('resetHue')
      assert.equal(await page.locator('[data-part].changed').count(), 0)
      assert.equal(await text('resultA'), await text('resultB'))
      await click('sameCase')
      assert.equal(await text('mergeMatch'), 'Same 2 keys')
      await click('conflictCase')
      const error = 'Conflicting definitions of Palette'
      assert.equal(await text('resultA'), error)
      assert.equal(await text('resultB'), error)
      await click('replayRows')
      assert.equal(await text('mergeMatch'), 'Same 3 keys')
      await noOverflow()
      await click('splitCase')
      assert.equal(await text('resultA'), 'Plan ' + (await text('newHash')).slice(0, 10))

      const bFirst = width === 390
      await click(bFirst ? 'sendB' : 'sendA')
      assert.equal(await text('treeState'), 'Trees differ')
      if (bFirst) {
        assert.equal(await text('eligibilityA'), 'blocked')
        assert.notEqual(await text('peerHashA'), await text('peerHashB'))
      }
      await click(bFirst ? 'sendA' : 'sendB')
      assert.equal(await text('treeState'), 'Trees agree')
      assert.equal(await text('localB'), 'Missing')
      assert.equal(await text('vectorB'), 'Base 6A 1B 1')
      await click('peerReplay')
      assert.equal(await page.locator('#operations tr').count(), 2)
      await click('peerEnable')
      assert.equal(await text('eligibilityB'), 'eligible')
      assert.equal(await text('localB'), 'Missing')
      assert.equal(await page.locator('#operations tr').count(), 3)
      await click('peerFetch')
      assert.equal(await text('localB'), '1e 87')
      assert.equal(await text('vectorB'), 'Base 6A 1B 2')
      await click('peerReset')
      await noOverflow()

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

      const requests = []
      page.on('request', (req) => requests.push(req.url()))
      await click('add')
      await count(12)
      assert.deepEqual(requests, [], 'first emitter reads the bundled palette')
      await click('remove')
      await count(0)
      await click('builderNode')
      assert.match(await page.locator('#focusLink').getAttribute('href'), /site\/compile-particles.mjs$/)
      await click('appLevel')
      assert.equal(await text('focusName'), 'Palette reader')
      assert.equal(await page.locator('#siteMap').isVisible(), false)
      await click('sessionNode')
      assert.match(await page.locator('#focusLink').getAttribute('href'), /src\/koota.ts$/)
      await noOverflow()
      await page.locator('#siteLevel').press('Enter')
      assert.equal(await text('focusName'), 'Browser')
      assert.equal(await page.locator('#appMap').isVisible(), false)
      const scrub = page.locator('#deltaEdits')
      const firstCost = await text('deltaSize')
      await scrub.press('End')
      assert.equal(await text('deltaCount'), '16 / 16')
      assert.ok((await text('deltaSize')) !== firstCost)
      await scrub.press('Home')
      assert.equal(await text('deltaSize'), firstCost)
      await scrub.press('ArrowRight')
      await scrub.press('ArrowRight')
      assert.match(await text('deltaResult'), /0 B for cobalt/)

      const labPhase = async (phase) => page.locator('#commit[data-phase="' + phase + '"]').waitFor()
      await labPhase('idle')
      await click('stepLab')
      await click('cancelLab')
      await labPhase('idle')
      await click('commitLab')
      assert.equal(await text('lastCommit'), '[]')
      await click('stepLab')
      assert.equal(await text('calls'), '2 reads')
      await click('stepLab')
      await labPhase('ready')
      await click('cancelLab')
      await labPhase('idle')
      await click('resetLab')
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
      await click('spawnLab')
      assert.equal(await text('labNeeds'), '0')
      assert.equal(await text('labCount'), '14')
      await click('commitLab')
      await labPhase('idle')
      assert.equal(await text('labCount'), '0')
      await click('stepLab')
      await click('resetLab')
      await labPhase('idle')
      assert.equal(await text('calls'), '0 reads')

      const scores = () => page.locator('.podium tbody td:last-child').allTextContents()
      assert.deepEqual(await scores(), ['10 pts', 'Racing', 'Racing'])
      assert.equal(await text('batchTarget'), 'Update available')
      await click('stage')
      assert.equal(await text('batchTarget'), 'Update loaded')
      assert.equal(await text('raceTitle'), 'Race results')
      assert.equal(await text('activePoints'), '10 / 8 / 6')
      await click('labels')
      await click('rules')
      assert.equal(await text('batchLabels'), 'v2')
      assert.equal(await text('batchRules'), 'v1')
      assert.match(await text('batchNote'), /false/)
      assert.equal(await text('raceTitle'), 'Night Cup')
      await click('finish')
      assert.deepEqual(await scores(), ['10 pts', '8 pts', '6 pts'])
      assert.equal(await text('batchRules'), 'v1')
      await click('rules')
      assert.equal(await text('batchRules'), 'v2')
      assert.equal(await text('batchReads'), '2 file reads')
      assert.equal(await text('activePoints'), '20 / 16 / 12')
      assert.deepEqual(await scores(), ['10 pts', '8 pts', '6 pts'])
      await click('finish')
      assert.deepEqual(await scores(), ['20 pts', 'Racing', 'Racing'])
      await click('finish')
      assert.deepEqual(await scores(), ['20 pts', '16 pts', '12 pts'])
      await noOverflow()
      await click('batchReset')
      await page.locator('#stage:enabled').waitFor()
      assert.equal(await text('batchReads'), '1 file read')
      assert.deepEqual(await scores(), ['10 pts', 'Racing', 'Racing'])

      await click('stage')
      await click('finish')
      await click('finish')
      await click('rules')
      assert.deepEqual(await scores(), ['10 pts', 'Racing', 'Racing'])
      assert.equal(await text('activePoints'), '10 / 8 / 6')
      await click('batchReset')
      await page.locator('#stage:enabled').waitFor()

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
        const summaries = await page.locator('details > summary').all()
        for (const summary of summaries) await summary.click()
        await noOverflow()
        assert.deepEqual(
          await page
            .locator('pre:visible')
            .evaluateAll((nodes) =>
              nodes
                .filter((node) => node.scrollWidth > node.clientWidth + 1)
                .map((node) => node.textContent),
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
