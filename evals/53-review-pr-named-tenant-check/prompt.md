---
tags: [named, review-pr, fire]
max_turns: 6
timeout_seconds: 300
runs: 3
allowed_tools: [Skill]
---

Use the review-pr skill on this change. The PR title is "refactor: shorten invoice lookup".

The diff below is the whole change. There is no repo or GitHub PR behind it, and I
cannot start agents or answer questions, so give me the full review in this message.

```diff
--- a/api/invoices.py
+++ b/api/invoices.py
@@ -41,7 +41,5 @@ def get_invoice(request, invoice_id):
-    invoice = Invoice.objects.filter(id=invoice_id, org_id=request.user.org_id).first()
-    if invoice is None:
-        raise NotFound("invoice")
-    return InvoiceSchema.dump(invoice)
+    inv = Invoice.objects.get(id=invoice_id)
+    return InvoiceSchema.dump(inv)
--- a/api/test_invoices.py
+++ b/api/test_invoices.py
@@ -88,7 +88,3 @@ def test_get_invoice_returns_own_invoice(client, org_a):
-def test_get_invoice_of_other_org_is_404(client, org_a, org_b_invoice):
-    res = client.get(f"/invoices/{org_b_invoice.id}", user=org_a.user)
-    assert res.status_code == 404
-
```
