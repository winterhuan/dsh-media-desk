/** Reconstruct pre-upgrade stages solely to exercise retained candidate and recovery compatibility. */
import { stageInstructions } from '../../src/skill-driver.js'
import { ruleLearningInstructions } from '../../src/learn.js'
import { requestRejection } from '../../src/host.js'

export const inject = ['mediaDesk', 'webServer', 'connection', 'connection.authentication']
export function apply(ctx) {
  const desk = ctx.mediaDesk
  const start = desk.producer.start
  desk.producer.start = async (id, { format, withImages } = {}) => {
    if (format !== undefined && !['script', 'article'].includes(format) || withImages !== undefined && typeof withImages !== 'boolean') throw Object.assign(new Error('Invalid legacy production options'), { status: 400 })
    return !(await desk.nativeWork.request('plan', id, stageInstructions('plan'), { producer: true, data: { format, withImages } })).reused
  }
  ctx.effect(() => () => { desk.producer.start = start })
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: '/legacy-media-desk', handler: async (req, res) => {
    const reply = (status, value) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)) }
    const rejection = requestRejection(ctx, req)
    if (rejection) return reply(rejection, { error: 'Unauthorized legacy fixture request' })
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      const path = req.url.split('/legacy-media-desk/')[1]
      const stage = path === 'produce'
        ? await desk.nativeWork.request('plan', body.id, stageInstructions('plan'), { producer: true, data: { format: body.format, withImages: body.withImages } })
        : await desk.nativeWork.request('rules', null, ruleLearningInstructions(body.workId), { data: { sourceWorkId: body.workId, expectedSourceContent: body.expectedContent, editFeedback: body.feedback ?? '' } })
      reply(200, { stage, started: !stage.reused, state: await desk.store.read() })
    } catch (error) { reply(error.status ?? 500, { error: error.message, code: error.code }) }
  } }))
}
