---------------------------- MODULE MCRetryAfterPost ----------------------------
(* Partial receipt: issueTradeDocument does not mark the invoice PAID,
   so a retry after crash can post a second journal. *)
Workers == {"w1"}
Receipts == {"r1"}
Target == [w1 |-> "r1"]
Amount == [r1 |-> 400]
InvoiceTotal == 1000
AllowCrash == TRUE
MaxStarts == 2

VARIABLES
  pc, seenStatus, seenDocPaid, seenInvPaid, alreadyPaid, starts,
  receiptStatus, invoiceStatus, invoiceDocPaid, createdDocs, posted

INSTANCE TuitionReceiptConfirm
=============================================================================
