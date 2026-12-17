/* BeniQ · Login: detalles de interfaz. Se carga antes de chofer.js y no depende de él ni de Leaflet.
   Solo cambia lo que se ve (mostrar/ocultar clave, error en el campo, teclado abierto): no toca la autenticación ni los identificadores. */
window.loginMarcarError = function (boton) {
    try {
        const campo = boton.closest('form').querySelector('.lg-campo:has(input[type="password"], input[data-lg-visible])');
        if (!campo) return;
        campo.classList.remove('error'); void campo.offsetWidth; campo.classList.add('error');
        const input = campo.querySelector('input'); if (input) input.setAttribute('aria-invalid', 'true');
    } catch (e) {}
};
(function loginInterfaz() {
    const vista = document.getElementById('vista-login');
    if (!vista) return;
    // Mostrar / ocultar la clave
    vista.addEventListener('click', (e) => {
        const ojo = e.target.closest('.lg-ojo'); if (!ojo) return;
        const input = ojo.parentElement.querySelector('input'); if (!input) return;
        const ver = input.type === 'password';
        input.type = ver ? 'text' : 'password';
        if (ver) input.setAttribute('data-lg-visible', ''); else input.removeAttribute('data-lg-visible');
        ojo.setAttribute('aria-pressed', ver ? 'true' : 'false');
        ojo.setAttribute('aria-label', ver ? 'Ocultar contraseña' : 'Mostrar contraseña');
        input.focus();
    });
    // El error se quita apenas el usuario vuelve a escribir o elegir
    vista.addEventListener('input', (e) => {
        const campo = e.target.closest && e.target.closest('.lg-campo');
        if (campo) { campo.classList.remove('error'); const i = campo.querySelector('input'); if (i) i.removeAttribute('aria-invalid'); }
    });
    // Teclado abierto: se oculta el camión y se acerca el campo para que el botón siga a la vista
    const vv = window.visualViewport;
    const hayTeclado = () => vv ? (window.innerHeight - vv.height > 140) : false;
    const alternar = () => document.body.classList.toggle('lg-teclado', hayTeclado() || vista.contains(document.activeElement) && /^(INPUT|SELECT)$/.test((document.activeElement || {}).tagName || '') && window.matchMedia('(max-width: 599px)').matches);
    if (vv) vv.addEventListener('resize', alternar);
    vista.addEventListener('focusin', (e) => {
        if (!/^(INPUT)$/.test(e.target.tagName)) return;
        alternar();
        setTimeout(() => { try { e.target.closest('.lg-form').querySelector('.lg-btn').scrollIntoView({ block: 'end', behavior: 'smooth' }); } catch (x) {} }, 320);
    });
    vista.addEventListener('focusout', () => setTimeout(() => { if (!vista.contains(document.activeElement)) document.body.classList.remove('lg-teclado'); else alternar(); }, 120));
})();
