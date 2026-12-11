// Polly, the Be Fierce hairless cat, redrawn as a faceted, athletic character for the
// homepage. Based on the original Polly (assets/polly-character.svg): peach skin, big
// dark eyes, gold medal. Adds an orange headband and red wristbands.
export const pollySvg = `
<svg class="polly-svg" viewBox="0 0 220 260" role="img" aria-label="Polly, a hairless cat in an orange headband, ready to run">
  <defs>
    <linearGradient id="pl-skin" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffd9c6"/><stop offset="1" stop-color="#e79c86"/></linearGradient>
    <linearGradient id="pl-shade" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f0b19c"/><stop offset="1" stop-color="#c97662"/></linearGradient>
    <linearGradient id="pl-band" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ff6a1a"/><stop offset="1" stop-color="#d32f3a"/></linearGradient>
    <linearGradient id="pl-gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff2a8"/><stop offset="1" stop-color="#e5a50a"/></linearGradient>
    <radialGradient id="pl-shadow"><stop offset="0" stop-color="#000" stop-opacity=".45"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
  </defs>
  <ellipse class="pl-ground" cx="110" cy="248" rx="62" ry="9" fill="url(#pl-shadow)"/>
  <g class="pl-body">
    <!-- tail -->
    <path class="pl-tail" d="M150 196c26-4 42-24 38-48-2-10 10-12 12-2 6 32-16 60-48 62Z" fill="url(#pl-shade)" stroke="#7c3f2f" stroke-width="4" stroke-linejoin="round"/>
    <!-- legs -->
    <path d="M84 200l-6 38h22l2-34Z" fill="url(#pl-shade)" stroke="#7c3f2f" stroke-width="4" stroke-linejoin="round"/>
    <path d="M128 200l4 38h-22l-2-34Z" fill="url(#pl-shade)" stroke="#7c3f2f" stroke-width="4" stroke-linejoin="round"/>
    <!-- torso (faceted) -->
    <path d="M70 150l40-14 40 14 6 46-46 16-46-16Z" fill="url(#pl-skin)" stroke="#7c3f2f" stroke-width="4" stroke-linejoin="round"/>
    <path d="M110 136v76M70 150l40 22 40-22" fill="none" stroke="#c97662" stroke-width="2" opacity=".5"/>
    <!-- arms with wristbands -->
    <path class="pl-arm-l" d="M72 156c-18 6-26 20-24 34" fill="none" stroke="#7c3f2f" stroke-width="16" stroke-linecap="round"/>
    <path class="pl-arm-l" d="M72 156c-18 6-26 20-24 34" fill="none" stroke="url(#pl-skin)" stroke-width="9" stroke-linecap="round"/>
    <rect x="40" y="180" width="16" height="9" rx="3" fill="#d32f3a" transform="rotate(-8 48 184)"/>
    <path class="pl-arm-r" d="M148 156c18 2 30-10 32-26" fill="none" stroke="#7c3f2f" stroke-width="16" stroke-linecap="round"/>
    <path class="pl-arm-r" d="M148 156c18 2 30-10 32-26" fill="none" stroke="url(#pl-skin)" stroke-width="9" stroke-linecap="round"/>
    <rect x="172" y="128" width="16" height="9" rx="3" fill="#d32f3a" transform="rotate(-62 180 132)"/>
    <!-- medal -->
    <path d="M98 150l12 20 12-20" fill="none" stroke="#111827" stroke-width="5" stroke-linejoin="round"/>
    <circle cx="110" cy="176" r="10" fill="url(#pl-gold)" stroke="#7c3f2f" stroke-width="3"/>
    <path d="M106 176l3 3 5-6" fill="none" stroke="#7c3f2f" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
  <g class="pl-head">
    <!-- ears -->
    <path d="M58 64 40 12c-1-6 5-9 9-6l40 32Z" fill="url(#pl-skin)" stroke="#7c3f2f" stroke-width="5" stroke-linejoin="round"/>
    <path d="M60 52 50 24l24 20Z" fill="#f2a08c"/>
    <path d="M162 64 180 12c1-6-5-9-9-6l-40 32Z" fill="url(#pl-skin)" stroke="#7c3f2f" stroke-width="5" stroke-linejoin="round"/>
    <path d="M160 52 170 24l-24 20Z" fill="#f2a08c"/>
    <!-- head (faceted) -->
    <path d="M110 28l46 16 18 40-10 44-54 22-54-22-10-44 18-40Z" fill="url(#pl-skin)" stroke="#7c3f2f" stroke-width="5" stroke-linejoin="round"/>
    <path d="M110 28v122M64 44l46 40 46-40M46 84l64 0 64 0" fill="none" stroke="#c97662" stroke-width="1.6" opacity=".35"/>
    <!-- headband -->
    <path d="M58 58c32-14 72-14 104 0l-4 14c-30-12-66-12-96 0Z" fill="url(#pl-band)" stroke="#7c3f2f" stroke-width="3" stroke-linejoin="round"/>
    <path d="M160 62l22 6-6 12-18-6Z" fill="#d32f3a" stroke="#7c3f2f" stroke-width="3" stroke-linejoin="round"/>
    <!-- brows -->
    <path d="M70 84l24 6M150 84l-24 6" stroke="#7c3f2f" stroke-width="5" stroke-linecap="round"/>
    <!-- eyes -->
    <g class="pl-eyes">
      <ellipse cx="84" cy="104" rx="14" ry="17" fill="#101828"/>
      <ellipse cx="136" cy="104" rx="14" ry="17" fill="#101828"/>
      <g class="pl-pupils">
        <circle cx="89" cy="98" r="5" fill="#fff"/><circle cx="141" cy="98" r="5" fill="#fff"/>
        <circle cx="80" cy="110" r="2.2" fill="#fff" opacity=".7"/><circle cx="132" cy="110" r="2.2" fill="#fff" opacity=".7"/>
      </g>
    </g>
    <!-- nose & grin -->
    <path d="M104 120h12l-6 7Z" fill="#9f4f47"/>
    <path d="M96 132c8 8 20 8 28 0" fill="none" stroke="#7c3f2f" stroke-width="4" stroke-linecap="round"/>
    <path d="M60 118l-22-4M60 126l-20 4M160 118l22-4M160 126l20 4" stroke="#7c3f2f" stroke-width="2.4" stroke-linecap="round" opacity=".5"/>
  </g>
</svg>`;
