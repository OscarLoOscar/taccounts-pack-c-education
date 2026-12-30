---------------------------- MODULE MCRetryAfterPost ----------------------------
(* Partial receipt crash/retry: reuse the same document and journal. *)
Workers == {"w1"}
Receipts == {"r1"}
Target == [w1 |-> "r1"]
Amount == [r1 |-> 400]
InvoiceTotal == 1000
AllowCrash == TRUE
MaxStarts == 2

VARIABLES
  pc, starts, lockHolder, receiptStatus, claimed, invoiceStatus,
  createdDocs, posted

INSTANCE TuitionReceiptConfirm
=============================================================================
