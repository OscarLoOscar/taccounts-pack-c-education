---------------------------- MODULE MCFullCrash ----------------------------
(* Full-amount receipt crash/retry: recover even if the invoice is already PAID. *)
Workers == {"w1"}
Receipts == {"r1"}
Target == [w1 |-> "r1"]
Amount == [r1 |-> 1000]
InvoiceTotal == 1000
AllowCrash == TRUE
MaxStarts == 2

VARIABLES
  pc, starts, lockHolder, receiptStatus, claimed, invoiceStatus,
  createdDocs, posted

INSTANCE TuitionReceiptConfirm
=============================================================================
