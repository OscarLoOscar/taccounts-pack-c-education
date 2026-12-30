---------------------------- MODULE MCTwoReceipts ----------------------------
Workers == {"w1", "w2"}
Receipts == {"r1", "r2"}
Target == [w1 |-> "r1", w2 |-> "r2"]
Amount == [r1 |-> 600, r2 |-> 600]
InvoiceTotal == 1000
AllowCrash == FALSE
MaxStarts == 1

VARIABLES
  pc, seenStatus, seenDocPaid, seenInvPaid, alreadyPaid, starts,
  receiptStatus, invoiceStatus, invoiceDocPaid, createdDocs, posted

INSTANCE TuitionReceiptConfirm
=============================================================================
