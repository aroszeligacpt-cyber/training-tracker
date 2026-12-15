/* AT Fitness service worker — Web Push reminders only.
   Deliberately has NO fetch handler and caches nothing, so the app is always loaded fresh from the network. */
self.addEventListener('install',function(){self.skipWaiting()});
self.addEventListener('activate',function(e){e.waitUntil(self.clients.claim())});
self.addEventListener('push',function(e){var d={};try{d=e.data?e.data.json():{}}catch(x){d={body:e.data?e.data.text():''}}
 e.waitUntil(self.registration.showNotification(d.title||'AT Fitness',{body:d.body||'Reminder',icon:'icon-192.png',badge:'icon-192.png',tag:d.tag||'atf-rem',renotify:true,data:{url:d.url||'./'}}))});
self.addEventListener('notificationclick',function(e){e.notification.close();var url=new URL((e.notification.data&&e.notification.data.url)||'./',self.registration.scope).href;
 e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(function(L){for(var i=0;i<L.length;i++){if(L[i].url.indexOf(self.registration.scope)===0&&'focus' in L[i])return L[i].focus()}return self.clients.openWindow?self.clients.openWindow(url):null}))});
