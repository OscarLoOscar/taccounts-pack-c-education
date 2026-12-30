---------------------------- MODULE MCFullCrash ----------------------------
(* Full-amount receipt: posting marks the invoice TradeDocument PAID
   before the tuition receipt is CONFIRMED. A crash then retry is rejected
   as already paid, leaving an orphan journal. *)
Workers == {"w1"}
Receipts == {"r1"}
Target == [w1 |-> "r1"]
Amount == [r1 |-> 1000]
InvoiceTotal == 1000
AllowCrash == TRUE
MaxStarts == 2

VARIABLES
  pc, seenStatus, seenDocPaid, seenInvPaid, alreadyPaid, starts,
  receiptStatus, invoiceStatus, invoiceDocPaid, createdDocs, posted

INSTANCE TuitionReceiptConfirm
=============================================================================
