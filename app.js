'use strict';

const express = require('express');
const session = require('express-session');
const expressLayouts = require('express-ejs-layouts');
const path = require('path');

const { startCronJobs } = require('./services/cron');
const { createSessionStore } = require('./database/db');

const authRoutes = require('./routes/auth');
const dashboardRoutes = require('./routes/dashboard');
const ippoolRoutes = require('./routes/ippool');
const profileRoutes = require('./routes/profiles');
const secretRoutes = require('./routes/secrets');
const monitoringRoutes = require('./routes/monitoring');
const routerRoutes = require('./routes/router');
const accountingRoutes = require('./routes/accounting');

const app = express();
const PORT = process.env.PORT || 3201;
const HOST = process.env.HOST || '0.0.0.0';

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(expressLayouts);
app.set('layout', 'layouts/main');
app.set('layout extractScripts', true);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  store: createSessionStore(session),
  secret: process.env.SESSION_SECRET || 'pppoe-mikrotik-billing-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 24 * 60 * 60 * 1000,
    httpOnly: true,
  },
}));

app.use((req, res, next) => {
  res.locals.username = req.session?.username || null;
  next();
});

app.use('/', authRoutes);
app.use('/', dashboardRoutes);
app.use('/ippool', ippoolRoutes);
app.use('/profiles', profileRoutes);
app.use('/secrets', secretRoutes);
app.use('/monitoring', monitoringRoutes);
app.use('/router', routerRoutes);
app.use('/accounting', accountingRoutes);
app.get('/settings', (req, res) => res.redirect('/router'));

app.use((req, res) => {
  res.status(404).render('error', { title: '404', message: 'Halaman tidak ditemukan' });
});

app.use((err, req, res, _next) => {
  console.error(err);
  res.status(500).render('error', { title: 'Error', message: err.message });
});

startCronJobs();

app.listen(PORT, HOST, () => {
  console.log(`PPPoE Billing MikroTik berjalan di http://${HOST}:${PORT}`);
  console.log('Login default: admin / admin123');
});
