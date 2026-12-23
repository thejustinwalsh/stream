// The illustration draws only what the Koota query returns. Background stars
// stay small and fixed. Each moving light corresponds to one particle entity.
const series = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('')
const noise = (i) => (((Math.sin(i * 163.77 + 1) * 13415) % 1) + 1) % 1
const star = 'M0 -10 Q1 -1 8 0 Q1 1 0 10 Q-1 1 -8 0 Q-1 -1 0 -10'
function forest(start, count, step, base, height, color) {
  return (
    '<g fill="' +
    color +
    '">' +
    series(count, (i) => {
      const x = start + step * i
      const size = height * (0.28 + noise(i + start) * 0.84)
      return `<use href="#pine" transform="translate(${x} ${base(x)}) scale(${size / 100})"/>`
    }) +
    '</g>'
  )
}

export function night() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 440" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id="sky" x2="0" y2="1">
        <stop stop-color="#0a153f"/><stop offset=".27" stop-color="#293baf"/><stop offset=".49" stop-color="#8473d8"/><stop offset=".64" stop-color="#ffa184"/><stop offset=".76" stop-color="#ffd295"/>
      </linearGradient>
      <linearGradient id="sun" x2="0" y2="1"><stop stop-color="#fff19a"/><stop offset=".6" stop-color="#ff9061"/><stop offset="1" stop-color="#f74b38"/></linearGradient>
      <linearGradient id="water" x2="0" y2="1"><stop stop-color="#fc9d84"/><stop offset=".36" stop-color="#9a78d7"/><stop offset="1" stop-color="#0a57d7"/></linearGradient>
      <radialGradient id="halo"><stop stop-color="#fff"/><stop offset=".18" stop-color="#fff" stop-opacity=".54"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
      <path id="pine" d="M0 -100L-9 -67L-5 -69L-15 -47L-9 -50L-20 -27L-13 -30L-25 -6L-3 -9L-3 0H3V-9L25 -6L13 -30L20 -27L9 -50L15 -47L5 -69L9 -67Z"/>
      <pattern id="grain" width="95" height="73" patternUnits="userSpaceOnUse">
        ${series(360, (i) => `<circle cx="${noise(i) * 95}" cy="${noise(i + 544) * 73}" r=".6" fill="${i % 2 ? '#13163e' : '#fff'}" opacity=".16"/>`)}
      </pattern>
    </defs>
    <path fill="url(#sky)" d="M0 0H600V440H0z"/>
    ${series(134, (i) => `<circle cx="${Math.round(noise(i) * 600)}" cy="${Math.round(noise(i + 237) * 230)}" r="${(0.36 + noise(i + 35) * 0.94).toFixed(2)}" fill="#e5faff" opacity="${0.2 + noise(i - 184) * 0.65}"/>`)}
    <g fill="none" stroke="#aecefc" stroke-width="1" opacity=".47">
      <path d="M-6 232Q296 -27 631 88" stroke-dasharray="3 7"/><path d="M60 147Q224 52 411 65"/>
      <circle cx="365" cy="228" r="128"/><circle cx="365" cy="228" r="146" stroke-dasharray="2 8"/>
    </g>
    <circle cx="365" cy="228" r="108" fill="url(#sun)"/>
    <path d="M146 187L293 191H185ZM447 162L597 158L536 163ZM362 217L561 211L483 217ZM87 211L303 216H121Z" fill="#ffeed8" opacity=".66"/>
    <path d="M0 207L45 190L121 220L180 190L263 238L290 225L362 270L430 216L453 224L547 178L600 160V329H0" fill="#935eac"/>
    <path d="M0 162L30 147L97 215L132 198L176 236L195 220L301 276L365 282L437 244L505 179L536 198L600 122V326H0" fill="#4947b0"/>
    <path d="M30 147L97 215L62 189L79 227ZM132 198L176 236L153 222L164 249ZM195 220L301 276L247 264ZM505 179L478 226L455 238L468 218L437 244ZM600 122L572 197L559 198L549 225L536 198Z" fill="#ed8c9e"/>
    <path d="M0 184L47 220L83 214L162 265L182 250L298 281L341 295L448 267L513 226L538 236L600 198V318H0" fill="#262a84"/>
    <path d="M207 294H549L600 440H0Z" fill="url(#water)"/>
    ${series(64, (i) => `<path d="M${326 + noise(i) * 98} ${296 + noise(i + 40) * 63}h${1 + noise(i + 41) * 24}" stroke="#ffce82" opacity="${noise(i + 54)}"/>`)}
    <path fill="#0e205e" d="M0 193L60 228L170 263L313 290L356 303L214 312L308 325L147 340H0ZM600 180L548 226L408 290L368 296L496 310L436 315L600 344Z"/>
    ${forest(0, 105, 3, (x) => 212 + x * 0.29, 44, '#0e205e')}
    ${forest(408, 65, 3, (x) => 297 - (x - 408) * 0.44, 51, '#0e205e')}
    <path fill="#0e194c" d="M0 259L214 336L366 345L312 364L0 417ZM600 274L499 312L387 335L476 342L390 375L600 362Z"/>
    ${forest(0, 56, 5, (x) => 277 + x * 0.25, 82, '#0e194c')}
    ${forest(456, 32, 5, (x) => 339 - (x - 456) * 0.27, 104, '#0e194c')}
    <path fill="#080f31" d="M0 282Q210 365 407 375L600 319V440H0Z"/>
    ${forest(2, 20, 6, (x) => 302 + x * 0.44, 120, '#080f31')}
    ${forest(490, 21, 6, (x) => 375 - (x - 490) * 0.35, 134, '#080f31')}
    <path fill="url(#grain)" d="M0 0H600V440H0z"/>
  </svg><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 440" aria-hidden="true">
    <g id="particles"></g>
  </svg>`
}

const anchors = [
  [133, 130],
  [200, 92],
  [282, 104],
  [445, 87],
  [482, 137],
  [88, 223],
  [162, 186],
  [228, 157],
  [316, 219],
  [203, 264],
  [309, 310],
  [484, 261],
]
export function light(particle, index) {
  const { hue } = particle
  const [x, y] = anchors[index] ?? [112 + noise(index) * 365, 78 + noise(index + 84) * 235]
  const size = 0.7 + noise(index + 5) * 0.65
  const glow =
    hue === null
      ? ''
      : `<g class="lit" style="animation-delay:-${index * 0.3}s">
    <circle r="27" fill="hsl(${hue} 98% 58%)" opacity=".24"/>
    <circle r="18" fill="hsl(${hue} 98% 50%)" opacity=".56"/>
    <circle r="10" fill="hsl(${hue} 100% 69%)"/>
    <circle r="34" fill="url(#halo)" opacity=".55"/>
    <path d="${star}" fill="white" transform="scale(1.7)"/>
  </g>`
  return `<g transform="translate(${x},${y}) scale(${size})">
    <g class="firefly" style="animation-delay:-${index * 1.4}s;animation-duration:${4 + noise(index) * 6}s">
      ${glow}
      <path d="${star}" stroke="${hue === null ? '#3a3868' : 'none'}" stroke-width="1.5" fill="#fffdea"/>
    </g></g>`
}

const colors = {
  cobalt: ['#1346f2', '#ff5225', '#ffd44d', '#141a36'],
  orchid: ['#914af7', '#00ba91', '#ff8faf', '#221338'],
  coral: ['#ff5332', '#083bbf', '#ffbc81', '#231840'],
}
export function illustration({ palette, pattern }) {
  const [a, b, c, d] = colors[palette]
  const bands = [a, d, a, d, a, d, a, d]
  const paper = '#fff6df'
  const upper =
    pattern === 'arcs'
      ? bands.map((ink, i) => `<circle cx="80" cy="130" r="${128 - i * 15}" fill="${ink}"/>`).join('')
      : bands.map((ink, i) => `<path d="M${i * 32 - 90} 240l160 -248h36l-160 248Z" fill="${ink}"/>`).join('')
  return `<svg viewBox="0 0 320 370" aria-hidden="true">
    <rect width="320" height="370" fill="${paper}"/>
    <defs><clipPath id="frame"><path d="M0 0H280V330H0Z"/></clipPath></defs>
    <g transform="translate(20,20)" clip-path="url(#frame)">
      <path fill="${a}" d="M0 0H280V330H0Z"/>
      ${upper}
      <circle cx="201" cy="79" r="67" fill="${b}"/>
      <path d="M144 145H280V324H144Z" fill="${c}"/>
      <path fill="${b}" d="M0 175Q79 76 144 145V330H0Z"/>
      <path fill="${paper}" d="M0 213Q72 285 144 145Q144 289 0 301Z"/>
      <circle cx="61" cy="185" r="40" fill="${c}"/>
      <path fill="${d}" d="M0 330V301Q287 259 280 144V330Z"/>
      ${series(7, (i) => `<path d="M${144 + i * 20} 330V${312 - i * 10}" stroke="${a}" stroke-width="11"/>`)}
      <path transform="translate(178 205) scale(4.3)" d="${star}" fill="${d}"/>
      <path transform="translate(201 79) scale(3)" d="${star}" fill="${paper}"/>
    </g>
  </svg>`
}
