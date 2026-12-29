import { action, el } from './public-kit.js'

// No participant or case information is persisted here.
const storageKey = 'judgefight:sound:v1'
const channels = ['music', 'effects']
const levels = {
  join: .54, ready: .78, 'mine-a': .45, 'mine-b': .45, 'theirs-a': .36, 'theirs-b': .36,
  pivot: .66, highlight: .9, tick: .48, close: .7, gavel: 1, stamp: .84
}
const music = { lobby: .68, arena: .62, tension: .55, final: 1 }
function preferences() {
  let saved
  try { saved = JSON.parse(localStorage.getItem(storageKey)) } catch {}
  const valid = n => Number.isInteger(n) && n >= 1 && n <= 100
  return {
    music: saved?.music === true, effects: saved?.effects === true,
    musicLevel: valid(saved?.musicLevel) ? saved.musicLevel : 38,
    effectsLevel: valid(saved?.effectsLevel) ? saved.effectsLevel : 65
  }
}

function icon(path) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const line = document.createElementNS(ns, 'path')
  line.setAttribute('d', path)
  svg.append(line)
  return svg
}

export function installSound(header) {
  const Audio = window.AudioContext || window.webkitAudioContext
  let pref = preferences()
  let ctx, bus, unlocking, blocked = false
  let scene = 'idle', clock = () => 0, duration = 0
  let hidden = document.hidden, musicEpoch = 0, cueEpoch = 0, lastSecond, urgent = false
  const buffers = new Map()
  const voices = new Set()
  const panel = el('dialog', 'sound-panel')
  const trigger = action('', () => {
    panel.showModal()
    switches.music.button.focus({ preventScroll: true })
  })
  trigger.className = 'sound-trigger'
  trigger.setAttribute('aria-label', '소리 설정')
  trigger.setAttribute('aria-haspopup', 'dialog')
  header.querySelector('.wordmark').after(trigger)
  const switches = {}
  const top = el('div', 'sound-heading')
  const close = action('', () => panel.close())
  close.className = 'sound-close'
  close.setAttribute('aria-label', '닫기')
  close.append(icon('M5 5L19 19M19 5L5 19'))
  top.append(el('h2', '', '소리 설정'), close)
  const hint = el('p', 'sound-hint')
  hint.setAttribute('role', 'status')
  panel.setAttribute('aria-label', '소리 설정')
  panel.append(top)
  for (const channel of channels) {
    const bg = channel === 'music'
    const title = bg ? '배경음악' : '효과음'
    const line = el('div', 'sound-row')
    const button = action('', () => {
      pref[channel] = !pref[channel]
      save()
      if (!pref[channel]) stop(channel)
      else {
        if (ctx?.state === 'running') updateAudio()
        else unlock()
        if (!bg) cue('join')
      }
    })
    button.className = 'sound-toggle'
    button.setAttribute('role', 'switch')
    button.setAttribute('aria-label', title)
    const state = el('span', 'sound-state')
    button.append(icon(bg ? 'M9 17V5L20 3V15M9 17a3 2.6 0 1 1-6 0a3 2.6 0 1 1 6 0M20 15a3 2.6 0 1 1-6 0a3 2.6 0 1 1 6 0' :
      'M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4'), el('strong','',title), state, el('i','sound-switch'))
    const range = el('input')
    range.type = 'range'
    range.min = '1'
    range.max = '100'
    range.setAttribute('aria-label', title + ' 음량')
    const volume = el('output')
    range.oninput = () => { pref[channel + 'Level'] = range.valueAsNumber; save() }
    if (!bg) range.onchange = () => cue('join')
    const controls = el('div', 'sound-vol')
    controls.append(range, volume)
    line.append(button, controls)
    panel.append(line)
    switches[channel] = { button, range, volume, state }
  }
  panel.append(hint)
  document.body.append(panel)
  panel.addEventListener('close', () => trigger.focus({ preventScroll: true }))
  panel.addEventListener('click', event => {
    if (event.target !== panel) return
    const r = panel.getBoundingClientRect()
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) panel.close()
  })
  let volatile = false
  function draw() {
    const enabled = pref.music || pref.effects
    const status = pref.music && pref.effects ? '소리 켬' : pref.music ? '음악만' : pref.effects ? '효과음만' : '소리 꺼짐'
    trigger.classList.toggle('audible', enabled)
    if (trigger.textContent !== status) {
      trigger.title = status + ' · 소리 설정'
      trigger.replaceChildren(icon('M3 9h4l6-5v16l-6-5H3Z ' +
        (enabled ? 'M16 8q4 4 0 8m3-11q7 7 0 14' : 'M17 10l5 5m0-5l-5 5')), el('span','',status))
    }
    for (const key of channels) {
      const { button, range, volume, state } = switches[key]
      const level = pref[key + 'Level']
      button.setAttribute('aria-checked', String(pref[key]))
      state.textContent = pref[key] ? '켜짐' : '꺼짐'
      range.disabled = !pref[key]
      range.value = String(level)
      range.setAttribute('aria-valuetext', level + '%')
      volume.textContent = level + '%'
      if (bus) bus[key].gain.setTargetAtTime(pref[key] ? level / 100 : 0, ctx.currentTime, .012)
    }
    hint.textContent = !Audio ? '이 브라우저에서는 소리를 지원하지 않아요.' :
      blocked ? '소리를 재생할 수 없어요. 기기 설정이나 연결을 확인해 주세요.' :
      volatile ? '이번 화면에서만 설정이 유지돼요.' : '이 기기에 저장돼요. 다른 탭으로 가면 잠시 멈춰요.'
  }
  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(pref)) } catch { volatile = true }
    draw()
  }
  function stop(channel) {
    if (channel === 'music') musicEpoch++
    else cueEpoch++
    for (const v of voices) if (v.channel === channel) {
      v.gain.gain.cancelScheduledValues(ctx.currentTime)
      if (hidden) v.gain.disconnect()
      else v.gain.gain.setTargetAtTime(0, ctx.currentTime, .01)
      v.source.stop(ctx.currentTime + (hidden ? 0 : .055))
      voices.delete(v)
    }
  }
  function load(name) {
    if (!buffers.has(name)) {
      const ext = Object.hasOwn(music, name) ? '.mp3' : '.wav'
      const url = new URL('../assets/sound/' + name + ext, import.meta.url)
      buffers.set(name, fetch(url).then(async response => {
        if (!response.ok) throw new Error('audio unavailable')
        return ctx.decodeAudioData(await response.arrayBuffer())
      }).catch(() => {
        buffers.delete(name)
        blocked = true
        draw()
        return null
      }))
    }
    return buffers.get(name)
  }
  function start(channel, buffer, level, loop = false, offset = 0, delay = 0) {
    if (!buffer || !pref[channel] || hidden || ctx.state !== 'running') return
    const source = ctx.createBufferSource(), gain = ctx.createGain()
    source.buffer = buffer
    source.loop = loop
    source.connect(gain).connect(bus[channel])
    const at = ctx.currentTime + delay
    gain.gain.value = level
    if (loop) {
      gain.gain.setValueAtTime(0, at)
      gain.gain.linearRampToValueAtTime(level, at + .13)
    }
    const v = { channel, source, gain }
    voices.add(v)
    source.onended = () => { voices.delete(v); source.disconnect(); gain.disconnect() }
    source.start(at, offset % buffer.duration)
  }
  function cue(name, delay = 0) {
    if (!pref.effects || !ctx || hidden || !Object.hasOwn(levels, name)) return
    const epoch = cueEpoch, requested = performance.now()
    void load(name).then(buffer => {
      const elapsed = (performance.now() - requested) / 1000
      if (epoch === cueEpoch && elapsed < delay + .45) {
        start('effects', buffer, levels[name], false, 0, Math.max(0, delay - elapsed))
      }
    })
  }
  function track(name) {
    if (!pref.music || !ctx || hidden) return
    const epoch = musicEpoch
    void load(name).then(buffer => {
      if (epoch !== musicEpoch || !buffer) return
      const left = clock()
      if (scene === 'arena' && left <= 0) return
      const offset = name === 'arena' ? Math.max(0, duration - left) : name === 'tension' ? Math.max(0, 15 - left) : 0
      start('music', buffer, music[name], name === 'arena' || name === 'lobby', offset)
    })
  }
  function updateAudio() {
    if (!ctx || hidden || ctx.state !== 'running') return
    if (pref.effects) for (const name of Object.keys(levels)) {
      if (scene !== 'lobby' || ['join','ready'].includes(name)) void load(name)
    }
    if (pref.music && ![...voices].some(v => v.channel === 'music')) {
      stop('music')
      if (scene === 'arena' || scene === 'lobby') track(scene)
      if (scene === 'arena') {
        void load('tension')
        if (clock() <= 15) { urgent = true; track('tension') }
      }
      if (scene === 'review') void load('final')
    }
  }
  function unlock() {
    if (!Audio || hidden || unlocking || (!pref.music && !pref.effects) || ctx?.state === 'running') return
    try {
      if (!ctx) {
        ctx = new Audio({ latencyHint: 'interactive' })
        bus = { music: ctx.createGain(), effects: ctx.createGain() }
        const limit = ctx.createDynamicsCompressor()
        limit.threshold.value = -7
        limit.ratio.value = 8
        limit.connect(ctx.destination)
        for (const k of channels) {
          bus[k].gain.value = pref[k] ? pref[k + 'Level'] / 100 : 0
          bus[k].connect(limit)
        }
      }
      unlocking = true
      void ctx.resume().then(() => {
        if (hidden) return
        blocked = false
        draw()
        updateAudio()
      }, () => { blocked = true; draw() }).finally(() => { unlocking = false })
    } catch { blocked = true; draw() }
  }
  function enter(next, detail = {}) {
    if (scene === next) return
    stop('music')
    stop('effects')
    const previous = scene
    scene = next
    urgent = false
    lastSecond = undefined
    clock = detail.clock ?? (() => 0)
    duration = detail.duration ?? 0
    updateAudio()
    if (next === 'arena' && detail.animate) cue('ready')
    if (next === 'review' && previous === 'arena') cue('close')
    if (next === 'verdict' && detail.animate && ['review','arena'].includes(previous)) {
      track('final')
      cue('gavel', .12)
    }
  }
  function tick() {
    if (scene !== 'arena') return
    const left = clock()
    if (left <= 0) { enter('review'); return }
    if (left <= 15 && !urgent) { urgent = true; track('tension') }
    const second = Math.ceil(left)
    if (second <= 3 && second < lastSecond) cue('tick')
    // A slightly newer server clock estimate must not repeat an audible count.
    lastSecond = Math.min(second, lastSecond ?? second)
  }
  function pause() {
    hidden = true
    stop('music')
    stop('effects')
    if (ctx?.state === 'running') void ctx.suspend().then(() => { if (!hidden) unlock() }).catch(() => {})
  }
  function resume() {
    if (!hidden || document.hidden) return
    hidden = false
    if (ctx?.state === 'running') updateAudio()
    else if (ctx) unlock()
  }
  // Only the last interacted-with tab may play. Nothing identifying the room crosses tabs.
  let channel, owner = false
  try {
    channel = new BroadcastChannel(storageKey)
    channel.onmessage = event => {
      if (event.data === 'active' && owner) { owner = false; pause() }
    }
  } catch {}
  function claim() {
    if (document.hidden) return
    if (!owner) {
      owner = true
      channel?.postMessage('active')
      resume()
    }
    unlock()
  }
  function leave() { owner = false; pause() }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) leave()
    else if (document.hasFocus()) claim()
  })
  window.addEventListener('pagehide', leave)
  window.addEventListener('pageshow', event => { if (event.persisted && document.hasFocus()) claim() })
  window.addEventListener('focus', () => { if (ctx) claim() })
  for (const name of ['pointerdown', 'keydown', 'click']) document.addEventListener(name, claim, true)
  window.addEventListener('storage', event => {
    if (event.key !== storageKey && event.key !== null) return
    pref = preferences()
    for (const key of channels) if (!pref[key]) stop(key)
    draw()
    if (owner) updateAudio()
  })
  draw()
  return { enter, tick, cue }
}
