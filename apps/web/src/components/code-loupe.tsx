export function CodeLoupe() {
  return (
    <svg className="code-loupe" viewBox="0 0 280 102" aria-hidden="true" focusable="false">
      <defs>
        <g id="loupe-sample">
          <text x="21" y="29">{'{ "scripts": {'}</text>
          <text x="33" y="49">{'"test": "node test.js",'}</text>
          <text x="33" y="69">{'"postinstall": "echo ready"'}</text>
          <text x="21" y="89">{"} }"}</text>
        </g>
        <clipPath id="loupe-reveal">
          <circle cx="91" cy="65" r="25" />
        </clipPath>
      </defs>
      <rect className="loupe-panel" x=".5" y=".5" width="279" height="101" rx="10" />
      <use href="#loupe-sample" className="loupe-code" />
      <g className="loupe-travel">
        <circle className="loupe-glass" cx="91" cy="65" r="25" />
        <g clipPath="url(#loupe-reveal)">
          {/* Undo the lens movement inside the zoom so its center stays on the same character. */}
          <g transform="translate(91 65) scale(1.55) translate(-91 -65)">
            <g className="loupe-travel loupe-counter">
              <use href="#loupe-sample" className="loupe-highlight" />
            </g>
          </g>
        </g>
        <g className="loupe-ring">
          <circle cx="91" cy="65" r="25" />
          <path d="m109 83 12 12" />
        </g>
      </g>
    </svg>
  );
}
