// The tracker served at /script.js. Hand-minified; no cookies, no storage.
// It posts to the origin it was loaded from (or data-api if given) using a
// CORS "simple request" (text/plain body, no credentials), so no preflight is needed.
export const TRACKER_JS =
  '!function(){var s=document.currentScript;if(s){var d=s.getAttribute("data-domain"),' +
  'a=s.getAttribute("data-api")||new URL(s.src).origin+"/api/event",h=history,p=h.pushState;' +
  'function t(){try{fetch(a,{method:"POST",body:JSON.stringify({n:"pageview",u:location.href,d:d,r:document.referrer||null}),' +
  'keepalive:!0,credentials:"omit"}).catch(function(){})}catch(e){}}' +
  'h.pushState=function(){var r=p.apply(this,arguments);t();return r};' +
  'addEventListener("popstate",t);t()}}();\n';
