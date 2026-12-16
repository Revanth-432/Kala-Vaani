# 🎨 Kala Vaani (कलावाणी)

> **Empowering Marginalized Artisans Through Multimodal Generative AI***

[![Expo](https://img.shields.io/badge/Expo-React%20Native-000020?logo=expo)](https://expo.dev/)
[![NestJS](https://img.shields.io/badge/NestJS-Backend-E0234E?logo=nestjs)](https://nestjs.com/)
[![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL-3ECF8E?logo=supabase)](https://supabase.com/)
[![Prisma](https://img.shields.io/badge/Prisma-ORM-2D3748?logo=prisma)](https://www.prisma.io/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript)](https://www.typescriptlang.org/)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Kala Vaani is an **AI-powered digital business platform** that enables rural and marginalized artisans to transform handcrafted products into professional digital catalogs using **voice, images, and Generative AI**.

The platform simplifies product onboarding, automates marketing content creation, recommends fair pricing, and connects artisans directly with retail and B2B buyers.

---

# 🌟 Problem Statement

Millions of Indian artisans produce exceptional handmade products but struggle with:

- Low digital literacy
- Poor product presentation
- Language barriers
- Lack of professional marketing
- Limited online visibility
- Unfair pricing

Kala Vaani bridges this gap using **Multimodal AI**.

---

# ✨ Key Features

## 🎙️ Voice-First Smart Cataloging

- Speak naturally in Hindi or English
- Upload a single product photo
- Gemini extracts:
  - Product title
  - Category
  - Materials
  - Craft story
  - Product description
  - Tags

---

## 🖼️ AI Product Studio

Generate professional product assets from one image:

- Clean Background Removal
- 45° Isometric View
- Flat Lay View
- Macro Close-up

---

## 📢 AI Marketing Generator

Automatically creates:

- WhatsApp Posters
- Social Media Posters
- Product Caption
- Marketing Descriptions

---

## 💰 Fair Wage Pricing Engine

Transparent pricing based on:

- Raw materials
- Labour hours
- Minimum wages
- Profit margin

---

## 🔍 AI Semantic Marketplace

Powered by:

- PostgreSQL
- pgvector
- Vector Embeddings

Buyers can search naturally:

> "Handmade bamboo baskets under ₹1000"

instead of exact keyword matching.

---

## 📦 Order Management

Supports

- Retail Orders
- Wholesale Orders
- Order Tracking
- Delivery Status
- B2B Inquiries

---

# 🏗️ Architecture

```
kala-vaani/
│
├── apps/
│   ├── backend/
│   └── mobile/
│
├── packages/
│   └── database/
│
└── README.md
```

---

# 🛠 Tech Stack

## Frontend

- Expo
- React Native
- Expo Router
- NativeWind
- TailwindCSS
- Zustand

## Backend

- NestJS
- Node.js
- TypeScript

## Database

- PostgreSQL
- Supabase
- Prisma ORM
- pgvector

## AI Stack

- Google Gemini 1.5 Flash
- Pollinations AI
- Stability AI
- Background Removal API

---

# 🗄 Database Overview

Core entities:

- Users
- Profiles
- Products
- Product Metadata
- Media
- Pricing
- Orders

Supported Roles:

- Artisan
- Buyer
- Admin

---

# 🚀 Getting Started

## Prerequisites

- Node.js 18+
- npm
- Expo Go
- Supabase Project

---

# Clone Repository

```bash
git clone https://github.com/revanth-432/SIH2026-Prototype.git

cd SIH2026-Prototype
```

---

# Install Dependencies

```bash
npm install
```

or

```bash
pnpm install
```

---

# Environment Variables

## Backend

Create

```
apps/backend/.env
```

```env
PORT=3000

DATABASE_URL=

DIRECT_URL=

SUPABASE_URL=

SUPABASE_SERVICE_ROLE_KEY=

GEMINI_API_KEY=

BG_REMOVAL_API_KEY=

STABLE_DIFFUSION_API_KEY=
```

---

## Mobile

Create

```
apps/mobile/.env
```

```env
EXPO_PUBLIC_API_URL=

EXPO_PUBLIC_SUPABASE_URL=

EXPO_PUBLIC_SUPABASE_ANON_KEY=
```

---

# Database Setup

```bash
cd packages/database

npx prisma db push

npx prisma db seed
```

---

# Run Backend

```bash
cd apps/backend

npm install

npm run start:dev
```

Backend

```
http://localhost:3000/api
```

Swagger

```
http://localhost:3000/api/docs
```

---

# Run Mobile App

```bash
cd apps/mobile

npm install

npx expo start -c
```

Scan the QR code using **Expo Go**.

---

# 📱 User Flow

### Artisan

```
Register

↓

Capture Product

↓

Voice Description

↓

AI Processing

↓

Review Generated Catalog

↓

Generate Posters

↓

Publish

↓

Receive Orders
```

---

### Buyer

```
Browse Products

↓

AI Search

↓

View Product

↓

Place Order

↓

Track Order
```

---

---

# 🔮 Future Scope

- Regional Language Expansion
- ONDC Integration
- AI Sales Analytics
- Voice Commerce
- QR-Based Artisan Profiles
- AI Inventory Forecasting

---

# 👨‍💻 Team

**Team Name:** Kala Vaani

### Members

- Revanth
- *(Add remaining team members)*

---

# 📄 License

This project is developed for **Smart India Hackathon (SIH)**.

```
MIT License
```

---

# ⭐ Support

If you like this project,

⭐ Star this repository.

---

> **Kala Vaani — Preserving India's Craft Heritage through AI.**

## Phase 1 checkout and inventory

For existing PostgreSQL installations, pause checkout, back up the database and apply [phase1_inventory.sql](packages/database/prisma/phase1_inventory.sql) once before deploying the updated API and app. Fresh installations using the updated Prisma schema already contain the columns. Regenerate the database client with `npm run generate -w @artisan/database`.

- Existing products start with zero available retail units. The old `baseStock` field is a per-order cap, not a physical count. Sellers should enter the actual unreserved quantity in Catalog before retail sales resume. Reconcile legacy open orders separately. Cancelling a legacy order does not credit inventory that was never deducted.
- New listings accept a positive INR unit price or a range. The range midpoint rounds to the nearest paise. Accepted wholesale quotes are made to order and use the negotiated quantity and price.
- Checkout creates one order per artisan. The result includes all order IDs, the combined total and a single optional Razorpay payment. An unchanged retry on the same checkout screen reuses the request ID. Pending online orders hold units for 30 minutes. The API checks expired reservations every minute while running and releases them only if the gateway reports no payments or only failed attempts. Reconcile unresolved transactions before releasing them. Phase 2 adds pre-shipment refunds for paid online orders.

### Regression tests

Run `npm run test:phase1` from the repository root after generating Prisma Client. This builds both TypeScript packages, checks the mobile app and runs the Node tests. PostgreSQL tests are skipped unless `PHASE1_TEST_URL` points to a disposable local database with the schema name `kv_phase1`. The payment gateway and mobile storage are simulated.

Example PowerShell setup for a disposable local PostgreSQL instance with a configured test account

```powershell
$env:PHASE1_TEST_URL = 'postgresql://testuser:testpassword@127.0.0.1:5432/testdb?schema=kv_phase1'
$env:DATABASE_URL = $env:PHASE1_TEST_URL
$env:DIRECT_URL = $env:PHASE1_TEST_URL
npx prisma db push --schema packages/database/prisma/schema.prisma
npm run test:phase1
```

## Phase 2 payment operations and server-side catalog AI

Apply [phase2_payments.sql](packages/database/prisma/phase2_payments.sql) once to a Phase 1 database before updating the server. For a new database use the current Prisma schema. Regenerate Prisma Client. Keep all credentials on the API host. Supply a real SUPABASE_JWT_SECRET, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. Only server-managed Supabase app metadata may grant ADMIN.

- Set GEMINI_API_KEY on the server and optionally GEMINI_MODEL. Revoke and replace any provider key used in a distributed mobile build. The app sends a photo and optional voice note to authenticated POST /api/v1/catalog/analyze with a 7 MiB limit per file.
- Configure RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and a separate RAZORPAY_WEBHOOK_SECRET. Start with test credentials. Use automatic capture. Register the HTTPS endpoint /api/v1/webhooks/razorpay for payment.captured, order.paid, refund.created, refund.processed, refund.failed and available transfer events. Preserve the raw request body for [signature validation](https://razorpay.com/docs/webhooks/validate-test/).
- Set RAZORPAY_LINKED_ACCOUNTS to a JSON object mapping artisan UUIDs to verified Razorpay Route linked account IDs. Leave it empty to disable transfers. Confirm Route is enabled before testing. This implementation transfers the full delivered seller subtotal in INR. It does not compute platform fees, taxes or COD remittances.

### Operations

All paths below use the default /api/v1 prefix. Order actions require a bearer token.

| Endpoint | Scope | Behaviour |
|---|---|---|
| POST /orders/:id/reconcile | Buyer | Check the entire checkout against captured gateway funds |
| POST /orders/:id/cancel | Buyer | Cancel a pending or confirmed COD order or initiate a [refund](https://razorpay.com/docs/api/refunds/create-normal/) of that seller's online subtotal |
| GET /orders/finance?after=UUID | Admin | List up to 100 open exceptions, movements and eligible transfers. Omit after for the first page |
| POST /orders/:id/settle | Admin | Start a [Route transfer](https://razorpay.com/docs/api/payments/route/create-transfers-payments/) for a delivered, paid order |
| POST /orders/:id/movement/:reference | Admin | Verify an existing refund or transfer reference against provider data |

The API polls open transactions every minute while running. A processed transfer stays TRANSFERRED until the provider reports settlement. Uncertain responses enter REVIEW. Look up the original transaction in the provider dashboard using the kala_order note before attaching its reference. Never resubmit an uncertain debit. A late payment on a cancelled or COD checkout is flagged LATE_CAPTURE for manual reconciliation. Failed movements without a valid reference and late captures require operator resolution. Post-shipment returns, reversals and chargebacks remain manual.

### Verification

Use the disposable PostgreSQL instructions above and run `npm run test:phase2` to build, type-check and run both suites. The HTTP suite uses local Nest routes and simulated Supabase Auth, Razorpay and Gemini responses. PostgreSQL tests skip when PHASE1_TEST_URL is unset. Before production, verify the full payment lifecycle in a provider test account with a reachable webhook endpoint and linked accounts.
