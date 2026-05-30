'use strict';

// Global helpers for SweetAlert2 toast
window.showToast = function(message, type) {
  Swal.fire({
    toast: true,
    position: 'top-end',
    icon: type || 'success',
    title: message,
    showConfirmButton: false,
    timer: 3000,
  });
};
