/* JDT TECHNOLOGICS — Service worker de avisos de la oficina (Firebase Cloud Messaging).
   Muestra las notificaciones cuando la página está cerrada o en segundo plano
   y, al tocarlas, abre (o enfoca) la oficina del panel. */
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js");

firebase.initializeApp({
    apiKey: "AIzaSyBDEPIl9Mfot7LHMSz75wZUJfMzFM2eMXI",
    authDomain: "jdttechnologics.firebaseapp.com",
    projectId: "jdttechnologics",
    messagingSenderId: "460315228051",
    appId: "1:460315228051:web:eb210912f827136c765a66"
});
// Con "notification" en el mensaje, el SDK ya la muestra sola; esto solo inicializa el canal.
firebase.messaging();

self.addEventListener("notificationclick", (e) => {
    e.notification.close();
    const destino = new URL("/admin/#oficina", self.location.origin).href;
    e.waitUntil((async () => {
        const ventanas = await clients.matchAll({ type: "window", includeUncontrolled: true });
        const abierta = ventanas.find(v => new URL(v.url).pathname.startsWith("/admin"));
        if (abierta) { await abierta.focus(); return abierta.navigate ? abierta.navigate(destino).catch(() => {}) : null; }
        return clients.openWindow(destino);
    })());
});
