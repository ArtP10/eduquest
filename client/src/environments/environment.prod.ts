// Production build: the SPA and the API are served from ONE origin (a reverse
// proxy routes API/WebSocket paths to the server), so the backend URL is the
// page's own origin. It must be absolute: the Colyseus SDK and Socket.IO need
// a full URL, so an empty string would not work. Swapped in for
// environment.ts on `ng build` via angular.json's `fileReplacements`.
export const environment = {
  production: true,
  apiUrl: window.location.origin
};
