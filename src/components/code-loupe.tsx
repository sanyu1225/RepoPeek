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
          <circle className="loupe-travel" cx="91" cy="65" r="22" />
        </clipPath>
      </defs>
      <rect className="loupe-panel" x=".5" y=".5" width="279" height="101" rx="10" />
      <use href="#loupe-sample" className="loupe-code" />
      <g clipPath="url(#loupe-reveal)">
        <rect className="loupe-glass" width="280" height="102" />
        <use href="#loupe-sample" className="loupe-highlight" />
      </g>
      <g className="loupe-travel loupe-ring">
        <circle cx="91" cy="65" r="23" />
        <path d="m107 81 11 11" />
      </g>
    </svg>
  );
}
