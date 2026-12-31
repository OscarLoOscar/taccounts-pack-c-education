---------------------------- MODULE MCSequential ----------------------------
Workers == {"w1"}
Receipts == {"r1"}
Target == [w1 |-> "r1"]
Amount == [r1 |-> 1000]
InvoiceTotal == 1000
AllowCrash == FALSE
MaxStarts == 1

VARIABLES
  pc, starts, lockHolder, receiptStatus, claimed, invoiceStatus,
  createdDocs, posted

INSTANCE TuitionReceiptConfirm
=============================================================================
