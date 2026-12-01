import fs from 'fs';

const file = 'src/components/POS.tsx';
const content = fs.readFileSync(file, 'utf-8');
const lines = content.split('\n');

const newFunctions = `  const printReceiptBluetooth = async (order: any) => {
    try {
      setIsBluetoothPrinting(true);
      if (navigator.bluetooth) {
         await bluetoothPrinter.connect();
         const bName = businessSettings.businessName || 'Catera Delights';
         const bAddr = businessSettings.businessAddress || 'Shop G01, Forestry Commission Bldg';
         const bPhone = businessSettings.businessPhone || 'Tel: +263 78 554 2368';
         const bFooter = businessSettings.receiptFooter || 'Thank you for choosing Catera Delights!';
         
         let receiptText = '\\n' + bName.padStart(Math.floor((32 + bName.length) / 2), ' ') + '\\n' +
                           bAddr.padStart(Math.floor((32 + bAddr.length) / 2), ' ') + '\\n' +
                           bPhone.padStart(Math.floor((32 + bPhone.length) / 2), ' ') + '\\n' +
                           '--------------------------------\\n' +
                           'Date: ' + new Date(order.date || order.createdAt).toLocaleString() + '\\n' +
                           'Order #' + (order.id || 'NEW') + '\\n' +
                           '--------------------------------\\n';
                           
         const itemsToPrint = order.items || (order.OrderItems ? order.OrderItems.map((oi: any) => ({
            name: oi.Item?.name || 'Item',
            cartQuantity: oi.quantity,
            price: oi.priceAtSale
         })) : []);
         
         itemsToPrint.forEach((item: any) => {
             const line = \`\${item.cartQuantity}x \${item.name}\`;
             const total = \`\${order.symbol || '$'}\${(item.cartQuantity * parseFloat(item.price) * (order.exchangeRate || 1)).toFixed(2)}\`;
             receiptText += \`\${line.substring(0, 22).padEnd(22, ' ')} \${total.padStart(9, ' ')}\\n\`;
         });
         
         receiptText += '--------------------------------\\n';
         receiptText += \`TOTAL:                  \${order.symbol || '$'}\${parseFloat(order.total || order.totalAmount || 0).toFixed(2)}\\n\`;
         receiptText += '--------------------------------\\n\\n';
         receiptText += bFooter.padStart(Math.floor((32 + bFooter.length) / 2), ' ') + '\\n\\n';
         
         await bluetoothPrinter.print(receiptText);
      } else {
         setBluetoothErrorModal({ isOpen: true, data: order, type: 'receipt' });
      }
    } catch (e) {
      console.error(e);
      setBluetoothErrorModal({ isOpen: true, data: order, type: 'receipt' });
    } finally {
      setIsBluetoothPrinting(false);
    }
  };

  const generateReceiptPDF = async (order: any) => {
      const { jsPDF } = await import('jspdf');
      const { default: autoTable } = await import('jspdf-autotable');

      const doc = new jsPDF({ format: [80, 150] }); // receipt size

      doc.setFontSize(14);
      doc.text(businessSettings.businessName || 'Catera Delights', 40, 10, { align: 'center' });
      doc.setFontSize(8);
      if (businessSettings.businessAddress) {
         doc.text(businessSettings.businessAddress, 40, 15, { align: 'center' });
      } else {
         doc.text('Shop G01, Forestry Commission Bldg', 40, 15, { align: 'center' });
      }
      
      if (businessSettings.businessPhone) {
         doc.text(\`Tel: \${businessSettings.businessPhone}\`, 40, 20, { align: 'center' });
      } else {
         doc.text('Tel: +263 78 554 2368', 40, 20, { align: 'center' });
      }

      doc.text(\`Date: \${new Date(order.date || order.createdAt).toLocaleString()}\`, 40, 28, { align: 'center' });
      if (order.id) doc.text(\`Order #\${order.id}\`, 40, 33, { align: 'center' });

      let itemsToPrint = [];
      if (order.items) itemsToPrint = order.items;
      else if (order.OrderItems) itemsToPrint = order.OrderItems.map((oi: any) => ({
         name: oi.Item?.name || 'Item',
         cartQuantity: oi.quantity,
         price: oi.priceAtSale
      }));

      autoTable(doc, {
        startY: 40,
        head: [['Item', 'Qty', 'Total']],
        body: itemsToPrint.map((item: any) => [
          item.name,
          item.cartQuantity.toString(),
          \`\${order.symbol || (order.currency === 'ZAR' ? 'R ' : '$')}\${(item.cartQuantity * parseFloat(item.price) * (order.exchangeRate || 1)).toFixed(2)}\`
        ]),
        theme: 'plain',
        styles: { fontSize: 8, cellPadding: 1 },
        headStyles: { fillColor: false, textColor: 0, fontStyle: 'bold' },
        margin: { left: 5, right: 5 }
      });

      const finalY = (doc as any).lastAutoTable.finalY || 40;

      doc.setFontSize(9);
      doc.text(\`Total: \${order.symbol || (order.currency === 'ZAR' ? 'R ' : '$')}\${parseFloat(order.total || order.totalAmount || 0).toFixed(2)}\`, 40, finalY + 5, { align: 'center' });
      doc.setFontSize(8);
      
      const bFooter = businessSettings.receiptFooter || 'Thank you for choosing Catera Delights!';
      doc.text(bFooter, 40, finalY + 12, { align: 'center' });
      
      doc.save(\`Receipt_\${order.id || 'New'}.pdf\`);
  };

  const generateReportPDF = async (reconcileData: any, reconcileDate: string) => {
      const { jsPDF } = await import('jspdf');
      const { default: autoTable } = await import('jspdf-autotable');

      const doc = new jsPDF();
      
      try {
        const imgRes = await fetch('/CD2.jpg');
        const imgBlob = await imgRes.blob();
        const imgBase64 = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result as string);
          reader.readAsDataURL(imgBlob);
        });
        doc.addImage(imgBase64, 'JPEG', 14, 12, 16, 16);
      } catch (e) {
        console.warn('Could not load logo for PDF', e);
      }

      doc.setFontSize(20);
      doc.text('End of Day Report', 34, 22);
      
      doc.setFontSize(11);
      doc.setTextColor(100);
      doc.text(\`Date: \${new Date(reconcileDate).toLocaleDateString()}\`, 34, 30);

      autoTable(doc, {
        startY: 45,
        head: [['Metric', 'Value']],
        body: [
          ['Retail Revenue', \`$\${parseFloat(reconcileData.posRevenue || '0').toFixed(2)}\`],
          ['Baking Revenue', \`$\${parseFloat(reconcileData.bakingRevenue || '0').toFixed(2)}\`],
          ['ZAR Sales', \`R \${parseFloat(reconcileData.posZarRevenue || reconcileData.posZwgRevenue || '0').toFixed(2)}\`],
          ['Total Orders', \`\${reconcileData.totalOrders || 0}\`],
          ['Items Sold', \`\${reconcileData.totalItemsSold || 0}\`]
        ],
        theme: 'grid',
        headStyles: { fillColor: [236, 72, 153] }
      });

      const finalY = (doc as any).lastAutoTable.finalY || 45;

      doc.setFontSize(14);
      doc.setTextColor(0);
      doc.text(\`Total Revenue (USD Eq): $\${parseFloat(reconcileData.totalRevenueUSD || '0').toFixed(2)}\`, 14, finalY + 15);

      if (reconcileData.categoryBreakdown && reconcileData.categoryBreakdown.length > 0) {
        autoTable(doc, {
          startY: finalY + 25,
          head: [['Category', 'Items Sold', 'Revenue']],
          body: reconcileData.categoryBreakdown.map((cat: any) => [
            cat.category,
            cat.itemsSold,
            \`$\${parseFloat(cat.revenue || '0').toFixed(2)}\`
          ]),
          theme: 'striped',
          headStyles: { fillColor: [236, 72, 153] }
        });
      }

      doc.save(\`End_Of_Day_Report_\${reconcileDate}.pdf\`);
  };

  const printReportBluetooth = async () => {
    if (!reconcileData) return;
    try {
      setIsBluetoothPrinting(true);
      if (navigator.bluetooth) {
         try {
            await bluetoothPrinter.connect();
            
            const bName = businessSettings.businessName || 'Catera Delights';
            let reportText = '\\n' + bName.padStart(Math.floor((32 + bName.length) / 2), ' ') + '\\n' +
                             '--------------------------------\\n' +
                             'END OF DAY REPORT\\n' +
                             'Date: ' + reconcileDate + '\\n' +
                             '--------------------------------\\n\\n';
                             
            const usdTotal = reconcileData.posTransactionsList?.filter((t:any) => t.currency === 'USD').reduce((acc:number, t:any) => acc + parseFloat(t.totalAmount), 0) || 0;
            const zarTotal = reconcileData.posTransactionsList?.filter((t:any) => t.currency === 'ZAR').reduce((acc:number, t:any) => acc + parseFloat(t.totalAmount), 0) || 0;
            const itemsSold = reconcileData.posTransactionsList?.reduce((acc:number, t:any) => acc + (t.items ? t.items.length : 0), 0) || 0;
            
            reportText += \`Total Sales:     \${reconcileData.posTransactionsList?.length || 0}\\n\`;
            reportText += \`Items Sold:      \${itemsSold}\\n\`;
            reportText += \`\\nRevenue (USD):   $\${usdTotal.toFixed(2)}\\n\`;
            reportText += \`Revenue (ZAR):   R \${zarTotal.toFixed(2)}\\n\`;
            reportText += \`--------------------------------\\n\`;
            
            if (reconcileData.posTransactionsList && reconcileData.posTransactionsList.length > 0) {
               reportText += \`Recent Transactions:\\n\`;
               reconcileData.posTransactionsList.slice(0, 5).forEach((tx: any) => {
                  const symbol = tx.currency === 'ZAR' ? 'R ' : '$';
                  reportText += \`INV-\${tx.id}  \${symbol}\${parseFloat(tx.totalAmount).toFixed(2)}\\n\`;
               });
            }
            
            reportText += \`--------------------------------\\n\\n\`;
            await bluetoothPrinter.print(reportText);
         } catch (e) {
            console.error('Bluetooth print failed', e);
            setBluetoothErrorModal({ isOpen: true, data: { reconcileData, reconcileDate }, type: 'report' });
         }
      } else {
         setBluetoothErrorModal({ isOpen: true, data: { reconcileData, reconcileDate }, type: 'report' });
      }
    } catch (e) {
      console.error(e);
      setBluetoothErrorModal({ isOpen: true, data: { reconcileData, reconcileDate }, type: 'report' });
    } finally {
      setIsBluetoothPrinting(false);
    }
  };`;

lines.splice(273, 135, newFunctions); 

fs.writeFileSync(file, lines.join('\n'));
console.log('Fixed POS.tsx functions');
