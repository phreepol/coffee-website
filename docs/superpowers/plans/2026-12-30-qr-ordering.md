# QR Ordering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** ลูกค้าสแกน QR สั่งและแนบสลิป บาริสต้าทำตามคิว เจ้าของดูรายงานวัน/เดือน/ปี

**Architecture:** เซิร์ฟเวอร์ `node:http` ตัวเดียว ให้บริการหน้าเว็บและ JSON API; `node:sqlite` เก็บข้อมูล; หน้าเว็บ poll ทุก 3 วินาที

**Tech Stack:** Node >= 24, node:sqlite, node:test, `qrcode` (dependency เดียว)

**Spec:** docs/superpowers/specs/2026-12-30-qr-ordering-design.md

## Global Constraints
- ราคาเป็นจำนวนเต็มบาท คำนวณที่เซิร์ฟเวอร์; เวลาไทย UTC+7; รายงานนับตาม `paid_at`
- สลิป JPG/PNG/WebP ไม่เกิน 5 MB เปิดได้เฉพาะผู้ล็อกอิน
- คำขอที่เปลี่ยนข้อมูลต้องมี header `X-Coffee: 1` (กัน CSRF)
- ข้อความบนหน้าจอเป็นภาษาไทย

## Review Focus
1. กดสั่งซ้ำ/เน็ตกระตุก → ได้ออร์เดอร์เดียว (`requestId` ไม่ซ้ำ)
2. พนักงานสองเครื่องกดพร้อมกัน → สำเร็จครั้งเดียว อีกครั้งได้ 409
3. ยอดช่วงเที่ยงคืนไทยลงถูกวัน
4. แก้ราคา/ชื่อเมนูแล้วรายงานเก่าไม่เปลี่ยน
5. token โต๊ะผิดหรือเมนูปิดขายแล้ว → ปฏิเสธพร้อมข้อความที่เข้าใจได้

## Tasks
- [x] **1. PromptPay** `src/promptpay.js` → `promptpayPayload(id: string, amount: number): string`; เทียบผลกับไลบรารี `promptpay-qr`
- [x] **2. Store** `src/store.js` → `openStore(file)` มี `syncTables, tables, tableByToken, menu, saveMenu, createOrder, order, attachSlip, act, board, slip, report`; test `test/store.test.js`
- [x] **3. HTTP** `src/app.js` → `createApp({store, config, slipsDir, baseUrl})`, `src/config.js`, `server.js`; test `test/app.test.js` (401/404/409/413/415, สิทธิ์พนักงานกับเจ้าของ)
- [x] **4. หน้าลูกค้า** `public/order.*`, `public/status.*`
- [x] **5. หน้าพนักงาน/เจ้าของ** `public/login.*`, `public/staff.*`, `public/owner.*`
- [x] **6. ตรวจจริงในเบราว์เซอร์** ครบทั้งเส้นทาง และเขียน README
