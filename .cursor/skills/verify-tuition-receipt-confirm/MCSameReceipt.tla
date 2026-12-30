---------------------------- MODULE MCSameReceipt ----------------------------
Workers == {"w1", "w2"}
Receipts == {"r1"}
Target == [w1 |-> "r1", w2 |-> "r1"]
Amount == [r1 |-> 1000]
InvoiceTotal == 1000
AllowCrash == FALSE
MaxStarts == 1

VARIABLES
  pc, seenStatus, seenDocPaid, seenInvPaid, alreadyPaid, starts,
  receiptStatus, invoiceStatus, invoiceDocPaid, createdDocs, posted

INSTANCE TuitionReceiptConfirm
=============================================================================
